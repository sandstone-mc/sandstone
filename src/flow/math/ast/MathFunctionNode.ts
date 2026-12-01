import type { SandstoneCore } from '../../../core/sandstoneCore'
import * as util from 'util'
import { MathContainerNode } from './MathContainerNode'
import { BindingScope } from './BindingScope'
import {
  formatArgValue,
  formatMath,
  getIndent,
  MATH_NODE_DEFAULT_DEPTH,
  MATH_INDENT,
} from './inspectHelpers'
import type { DataPointClass } from '../../../variables/Data'
import type { JsonContextFloatProvider } from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type { JsonContextIntProvider } from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import { StorageRefNode } from './nodes/leaves'
import type { MathExpressionNode } from './MathExpressionNode'
import type { MathNode } from './MathNode'
import type { Float, Integer } from './handles'
import type { MathChainAnalysis } from '../visitors/mathChainAnalysis'
import { MathOptions } from './MathFunction.ts';

export type MathFunctionOutputs = (
  | { kind: 'scalar', value: 'float' | 'integer' }
  | { kind: 'record', fields: Record<string, 'float' | 'integer'> }
)

export type QueuedProvider = (
  | { name: string, kind: 'float', json: JsonContextFloatProvider }
  | { name: string, kind: 'integer', json: JsonContextIntProvider }
)

const MC_IDENTIFIER = /^[a-z0-9._-]+$/

export function assertValidOutputFieldNames(fieldNames: readonly string[]): void {
  for (const field of fieldNames) {
    if (MC_IDENTIFIER.test(field)) continue
    throw new Error(
      `Math: the output field '${field}' is not a valid inside a Minecraft identifier.`
      + `May only contain lowercase letters, digits, '_', '.', and '-'.`,
    )
  }
}

export class MathFunctionNode extends MathContainerNode {
  static is(node: unknown): node is MathFunctionNode {
    return node instanceof MathFunctionNode
  }

  readonly bindings = new BindingScope()

  readonly outputs: MathFunctionOutputs

  allNodes: MathNode[] = []

  analyses: Map<string, unknown> = new Map()

  inputs: ReadonlyArray<MathExpressionNode> = []

  readonly perClassCounters: Map<string, number> = new Map()

  options?: MathOptions

  /**
   * Per-frame pending return value, if any. `_.return(v)` sets it;
   * subsequent nodes until the next control-flow boundary read from it
   * (or it is captured by the compile pass as one branch of a
   * `number_dispatcher` provider).
   */
  currentReturn: Float | Integer | undefined = undefined

  // TODO: Why is constantResult `MathExpressionNode` and can we merge recordConstantResult into constantResult?

  /**
   * Set by `ConstantFoldingVisitor` when the entire math function
   * chain folded to a single literal value (e.g. `add([rx, rx,
   * selfSub=0, selfDiv=1])` → `Literal(101)`).
   */
  constantResult: MathExpressionNode | null = null

  recordConstantResult: Record<string, number> | null = null

  /**
   * Per-field `StorageRefNode` for record output.
   */
  fieldResultRoots: Map<string, StorageRefNode> = new Map()

  get chainAnalysisResult(): MathChainAnalysis {
    const v = this.analyses.get('chain') as MathChainAnalysis | undefined
    if (v === undefined) {
      throw new Error(
        'MathFunctionNode.chainAnalysisResult: chain analysis missing (hint: did runDefaultMathVisitors run?)',
      )
    }
    return v
  }

  get returnHandleNameResult(): string | null {
    return (this.analyses.get('returnHandle') as string | null | undefined) ?? null
  }

  // TODO: These names suck
  private readonly handleStorageCache: Map<string, DataPointClass<'storage'>> = new Map()
  private readonly resultStorageCache: Map<string, DataPointClass<'storage'>> = new Map()
  private readonly fieldStorageCache: Map<string, DataPointClass<'storage'>> = new Map()

  // TODO: providersToRegister should be a Record

  providersToRegister: QueuedProvider[] = []

  queueProvider(entry: QueuedProvider): void {
    this.providersToRegister = this.providersToRegister.filter(
      (p) => p.name !== entry.name,
    )
    this.providersToRegister.push(entry)
  }

  resourceName: string | undefined = undefined

  invocationCount: number = 0

  /**
   * Flag set by `MathInvocationCompiler` after it has run the
   * optimization pass + registered the `FloatNumberProviderClass`
   * resource. Prevents repeated optimizations across multiple `__call__`
   * invocations of the same `MathFunction` (the AST is built once per
   * function and reused; the lowering pass must run once too).
   */
  isLoweredForInline = false

  constructor(
    sandstoneCore: SandstoneCore,
    inputs: ReadonlyArray<MathExpressionNode> = [],
    outputs: MathFunctionOutputs = { kind: 'scalar', value: 'float' },
  ) {
    super(sandstoneCore)
    this.inputs = inputs
    this.outputs = outputs
    assertValidOutputFieldNames(outputs.kind === 'record' ? Object.keys(outputs.fields) : [])
    sandstoneCore.mathStack.push(this)
  }

  /**
   * Pop the active math function off the stack.
   */
  dispose(): void {
    const stack = this.sandstoneCore.mathStack
    const idx = stack.lastIndexOf(this)
    if (idx >= 0) stack.splice(idx, 1)
  }

  /**
   * Run `callback` with `node` as the active math container (so any math
   * nodes created during the callback land in `node.body`). If the
   * callback pushes additional containers onto `mathStack` (nested ifs,
   * case bodies, awaits), pop them all back to where we started.
   *
   * Math DSL bodies are sync at compile time (no sleep/schedule), so the
   * "nested context leaks" case is narrower than MCFunction flow, but
   * condition-side sub-nodes can still construct combinator containers
   * (`MathConditionContainerNode`) without pushing the math stack. The
   * stack push/pop is for expression-side containers only.
   */
  balanceContext = (node: MathContainerNode, callback: () => void): void => {
    const stack = this.sandstoneCore.mathStack
    const depthBefore = stack.length
    node.generateBody(callback)
    while (stack.length > depthBefore) {
      stack.pop()
    }
  }

  getHandleStorage(handleName: string): DataPointClass<'storage'> {
    let cached = this.handleStorageCache.get(handleName)
    if (cached === undefined) {
      cached = this.sandstoneCore.pack.DataVariable(
        undefined,
        `math_${this.resourceName ?? '0'}_h_${handleName}`,
      )
      this.handleStorageCache.set(handleName, cached)
    }
    return cached
  }

  getResultStorageForField(
    fieldName: string,
    callIdx: number,
    useCallNamespace: boolean,
  ): DataPointClass<'storage'> {
    const key = `${fieldName}|${callIdx}|${useCallNamespace ? 'ns' : 's'}`
    let cached = this.fieldStorageCache.get(key)
    if (cached === undefined) {
      const suffix = useCallNamespace ? `_${callIdx}` : ''
      cached = this.sandstoneCore.pack.DataVariable(
        undefined,
        `math_${this.resourceName ?? '0'}_${fieldName}${suffix}`,
      )
      this.fieldStorageCache.set(key, cached)
    }
    return cached
  }

  getResultStorage(callIdx: number, useCallNamespace: boolean): DataPointClass<'storage'> {
    const key = `${callIdx}|${useCallNamespace ? 'ns' : 's'}`
    let cached = this.resultStorageCache.get(key)
    if (cached === undefined) {
      const suffix = useCallNamespace ? `_${callIdx}` : ''
      cached = this.sandstoneCore.pack.DataVariable(
        undefined,
        `math_${this.resourceName ?? '0'}_result${suffix}`,
      )
      this.resultStorageCache.set(key, cached)
    }
    return cached
  }

  getSharedInputStorage(position: number): DataPointClass<'storage'> {
    return this.sandstoneCore.pack.DataVariable(
      undefined,
      `math_${this.resourceName ?? '0'}_input_${position}`,
    )
  }

  /**
   * Set of every handle's `startNode` registered while this math function
   * is being populated. Populated by `BaseHandle._registerHandleWithActiveFunction`
   */
  readonly startNodes: Set<MathExpressionNode> = new Set()

  getValue(): unknown {
    return {
      type: 'MathFunction',
      outputs: this.outputs,
      body: this.body.map((n) => n.getValue()),
      bindings: [...this.bindings.names()],
    }
  }

  private formatOptions(): string {
    const opts = this.options as Record<string, unknown> | undefined
    if (!opts) return ''
    return Object.entries(opts)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}: ${typeof v === 'function' ? 'Function' : JSON.stringify(v)}`)
      .join(', ')
  }

  private headerLine(indent: string, depth: number): string {
    const opts = this.formatOptions()
    const argsText = opts ? `(${opts})` : ''
    if (depth <= 0) {
      return `${indent}${this.inspectClassName}${argsText}`
    }
    return `${indent}${this.inspectClassName}${argsText} ${util.styleText('yellow', '{')}`
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    const indent = getIndent(options)
    if (depth <= 0) {
      return `${indent}${this.inspectClassName}`
    }
    const nextIndent = indent + MATH_INDENT
    const lines: string[] = [this.headerLine(indent, depth)]

    if (this.inputs.length > 0) {
      lines.push(`${nextIndent}${util.styleText('gray', 'inputs')}`)
      for (const input of this.inputs) {
        const rendered = formatArgValue(input as Parameters<typeof formatArgValue>[0])
        lines.push(`${nextIndent}  ${rendered}`)
      }
    }

    lines.push(`${nextIndent}${util.styleText('gray', 'output(s)')}`)
    if (this.outputs.kind === 'scalar') {
      const scalarLabel = this.outputs.value === 'float' ? 'Float' : 'Integer'
      lines.push(`${nextIndent}  ${util.styleText('green', scalarLabel)}`)
    } else {
      lines.push(`${nextIndent}  ${util.styleText('green', 'Object')} ${util.styleText('yellow', '{')}`)
      const fields = Object.entries(this.outputs.fields)
      for (const [k, v] of fields) {
        const sep = fields[fields.length - 1][0] === k ? '' : ','
        lines.push(`${nextIndent}    ${k}: ${v}${sep}`)
      }
      lines.push(`${nextIndent}  ${util.styleText('yellow', '}')}`)
    }

    const allNodeSet = new Set(this.allNodes)
    const topLevel = this.allNodes.filter((n) => {
      if (n.internal) return false
      let p = n.parent
      while (p) {
        if (allNodeSet.has(p)) return false
        p = p.parent
      }
      return true
    })

    if (topLevel.length > 0) {
      lines.push(`${nextIndent}${util.styleText('gray', 'ast')}`)
      for (const child of topLevel) {
        lines.push(util.inspect(child, { indent: nextIndent } as Parameters<typeof util.inspect>[1]))
      }
    }
    lines.push(`${indent}${util.styleText('yellow', '}')}`)
    return lines.join('\n')
  }
}