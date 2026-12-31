/* eslint-disable @typescript-eslint/no-non-null-assertion */
import type { SandstoneCore } from 'sandstone/core'
import type { ConditionNode } from 'sandstone/flow'
import type { ConditionClass, DataPointClass } from 'sandstone/variables'

export class MacroArgument {
  public local: Map<string, string>

  public toMacro: (core?: SandstoneCore) => string

  constructor(protected sandstoneCore: SandstoneCore) {
    this.local = new Map()

    this.toMacro = (core?: SandstoneCore) => {
      let currentMCFunctionName: string = ''
      try {
        currentMCFunctionName = sandstoneCore.getCurrentMCFunctionOrThrow().resource.name
        // eslint-disable-next-line no-empty
      } catch {}

      const currentNodeName = this.sandstoneCore.currentNode?.name ?? ''

      // Try direct lookup first
      let result = this.local.get(currentNodeName) || this.local.get(currentMCFunctionName)

      // If not found, walk up the function path hierarchy
      // Child functions are named <parent>/<child>, so stripping path segments gives parent names
      if (!result) {
        let path = currentNodeName
        while (path.includes('/')) {
          path = path.substring(0, path.lastIndexOf('/'))
          result = this.local.get(path)
          if (result) break
        }
      }

      if (result === undefined) {
        // Emitting `$(undefined)` here produces an mcfunction that silently
        // substitutes nothing at runtime, so fail at compile time instead.
        const location = currentNodeName || currentMCFunctionName
        const registered = [...this.local.keys()]

        throw new Error(
          `[MacroArgument#toMacro] No macro variable is registered for this argument in \`${location || '<unknown>'}\`. `
            + (registered.length > 0
              ? `It is only registered in: ${registered.map((name) => `\`${name}\``).join(', ')}.`
              : 'It is not registered in any MCFunction.')
            + ' A macro argument has to be declared by the MCFunction that uses it.'
        )
      }

      core?.markMacroUsed(result)

      return `$(${result})`
    }
  }
}

export type Macroable<T, MACRO extends boolean> = MACRO extends true ? T | MacroArgument : T

export function isMacroArgument(core: SandstoneCore, arg: any) {
  if (typeof arg === 'object' && Object.hasOwn(arg, 'toMacro')) {
    // eslint-disable-next-line prefer-destructuring
    const local = (arg as MacroArgument).local

    let currentMCFunctionName: string = ''
    try {
      currentMCFunctionName = core.getCurrentMCFunctionOrThrow().resource.name
      // eslint-disable-next-line no-empty
    } catch {}
    const currentNodeName = core.currentNode?.name ?? ''
    if (arg instanceof MacroLiteral || local.has(currentMCFunctionName) || local.has(currentNodeName))
      return arg as MacroArgument
  }
  return undefined
}

export class MacroLiteral extends MacroArgument {
  public toMacro: (core?: SandstoneCore) => string

  constructor(
    public sandstoneCore: SandstoneCore,
    public strings: TemplateStringsArray,
    public macros: (MacroArgument | string | number)[],
  ) {
    super(sandstoneCore)

    this.toMacro = (core?: SandstoneCore) => {
      let result = ''

      for (const [i, string] of this.strings.entries()) {
        result += string

        const macro = this.macros[i]

        if (macro !== undefined && macro !== null) {
          if (typeof macro === 'string' || typeof macro === 'number') {
            result += `${macro}`
          } else {
            result += macro.toMacro(core)
            if (result.endsWith('}')) {
              console.warn('what', macro)
            }
          }
        }
      }

      return result
    }
  }
}

export class DataPointPickClass extends MacroArgument {
  /**
   * @internal
   */
  _toDataPoint(): DataPointClass<'storage'> {
    throw new Error('Not implemented')
  }
}

export class ConditionalDataPointPickClass extends DataPointPickClass implements ConditionClass {
  declare readonly __conditionClassBrand: true

  /**
   * @internal
   */
  _toMinecraftCondition(): ConditionNode {
    throw new Error('Not implemented')
  }
}
