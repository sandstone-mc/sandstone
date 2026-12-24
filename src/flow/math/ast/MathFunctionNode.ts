import type { SandstoneCore } from '../../../core/sandstoneCore'
import * as util from 'util'
import { MathContainerNode } from './MathContainerNode'
import { MathFrame } from './MathFrame'
import type { MathAnalyses } from './MathAnalyses'
import {
  formatArgValue,
  formatMath,
  getIndent,
  MATH_NODE_DEFAULT_DEPTH,
  MATH_INDENT,
} from './inspectHelpers'
import type { DataPointClass } from '../../../variables/Data'
import type { Score } from '../../../variables/Score'
import type { JsonContextFloatProvider } from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type { JsonContextIntProvider } from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import type { MathExpressionNode, MathKind } from './MathExpressionNode'
import type { MathChainAnalysis } from '../visitors/mathChainAnalysis'
import type { MathOptions } from './MathFunction.ts'
import type { MathPlan } from '../compile/mathPlan'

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

  readonly outputs: MathFunctionOutputs

  analyses: MathAnalyses = {}

  inputs: ReadonlyArray<MathExpressionNode> = []

  options?: MathOptions

  /**
   * Set by `ConstantFoldingVisitor` when a scalar math function's whole
   * chain folded to a single literal value (e.g. `add([rx, rx,
   * selfSub=0, selfDiv=1])` → `Literal(101)`).
   */
  constantResult: MathExpressionNode | null = null

  /**
   * Per-field scalar constants for a record output, set by
   * `ConstantFoldingVisitor`. Scalar outputs use `constantResult`; record
   * outputs have one value per output field, so they can't share the single
   * `MathExpressionNode` slot.
   */
  recordConstantResult: Record<string, number> | null = null

  get chainAnalysisResult(): MathChainAnalysis {
    const v = this.analyses.chain
    if (v === undefined) {
      throw new Error(
        'MathFunctionNode.chainAnalysisResult: chain analysis missing (hint: did runDefaultMathVisitors run?)',
      )
    }
    return v
  }

  get chainReachabilityResult(): Map<MathExpressionNode, Set<MathExpressionNode>> {
    const v = this.analyses.chainReachability
    if (v === undefined) {
      throw new Error(
        'MathFunctionNode.chainReachabilityResult: chain reachability analysis missing (hint: did runDefaultMathVisitors run?)',
      )
    }
    return v
  }

  get returnHandleNameResult(): string | null {
    return this.analyses.returnHandle ?? null
  }

  resultKind(): MathKind | undefined {
    return this.outputs.kind === 'scalar' ? this.outputs.value : undefined
  }

  private readonly handleStorages: Map<string, DataPointClass<'storage'>> = new Map()
  private readonly resultStorages: Map<string, DataPointClass<'storage'>> = new Map()
  private readonly fieldStorages: Map<string, DataPointClass<'storage'>> = new Map()
  private readonly sharedInputStorages: Map<number, DataPointClass<'storage'>> = new Map()
  private readonly sharedInputScores: Map<number, Score> = new Map()

  providersToRegister = new Map<string, QueuedProvider>()

  queueProvider(entry: QueuedProvider): void {
    this.providersToRegister.set(entry.name, entry)
  }

  resourceName: string | undefined = undefined

  /** Number of invocation bridges sharing this input-shape AST. */
  bridgeCount = 0

  /** Set once `runDefaultMathVisitors` has lowered and analyzed this AST. */
  isPrepared = false

  /** Memoized lowering plans keyed by input shape key. */
  readonly plans = new Map<string, MathPlan>()

  constructor(
    sandstoneCore: SandstoneCore,
    inputs: ReadonlyArray<MathExpressionNode> = [],
    outputs: MathFunctionOutputs = { kind: 'scalar', value: 'float' },
    rootFrame?: MathFrame,
  ) {
    const frame = rootFrame ?? new MathFrame(sandstoneCore, null)
    super(sandstoneCore, frame)
    frame.bind(this)
    this.inputs = inputs
    this.adoptChildren(inputs)
    this.outputs = outputs
    assertValidOutputFieldNames(outputs.kind === 'record' ? Object.keys(outputs.fields) : [])
    sandstoneCore.mathStack.push(frame)
  }

  /**
   * Pop the active math function off the stack.
   */
  dispose(): void {
    const stack = this.sandstoneCore.mathStack
    const idx = stack.lastIndexOf(this.frame)
    if (idx >= 0) stack.splice(idx, 1)
  }

  getHandleStorage(handleName: string): DataPointClass<'storage'> {
    let cached = this.handleStorages.get(handleName)
    if (cached === undefined) {
      cached = this.sandstoneCore.pack.DataVariable(
        undefined,
        `math_${this.resourceName ?? '0'}_h_${handleName}`,
      )
      this.handleStorages.set(handleName, cached)
    }
    return cached
  }

  getResultStorageForField(
    fieldName: string,
    callIdx: number,
    useCallNamespace: boolean,
  ): DataPointClass<'storage'> {
    const key = `${fieldName}|${callIdx}|${useCallNamespace ? 'ns' : 's'}`
    let cached = this.fieldStorages.get(key)
    if (cached === undefined) {
      const suffix = useCallNamespace ? `_${callIdx}` : ''
      cached = this.sandstoneCore.pack.DataVariable(
        undefined,
        `math_${this.resourceName ?? '0'}_${fieldName}${suffix}`,
      )
      this.fieldStorages.set(key, cached)
    }
    return cached
  }

  getResultStorage(callIdx: number, useCallNamespace: boolean): DataPointClass<'storage'> {
    const key = `${callIdx}|${useCallNamespace ? 'ns' : 's'}`
    let cached = this.resultStorages.get(key)
    if (cached === undefined) {
      const suffix = useCallNamespace ? `_${callIdx}` : ''
      cached = this.sandstoneCore.pack.DataVariable(
        undefined,
        `math_${this.resourceName ?? '0'}_result${suffix}`,
      )
      this.resultStorages.set(key, cached)
    }
    return cached
  }

  getSharedInputStorage(position: number): DataPointClass<'storage'> {
    let cached = this.sharedInputStorages.get(position)
    if (cached === undefined) {
      cached = this.sandstoneCore.pack.DataVariable(
        undefined,
        `math_${this.resourceName ?? '0'}_input_${position}`,
      )
      this.sharedInputStorages.set(position, cached)
    }
    return cached
  }

  getSharedInputScore(position: number): Score {
    let cached = this.sharedInputScores.get(position)
    if (cached === undefined) {
      cached = this.sandstoneCore.pack.Variable(
        undefined,
        `math_${this.resourceName ?? '0'}_input_${position}_score`,
      )
      this.sharedInputScores.set(position, cached)
    }
    return cached
  }

  /**
   * Set of every handle's `startNode` registered while this math function
   * is being populated. Populated by `BaseHandle._registerHandleWithActiveFunction`
   */
  readonly startNodes: Set<MathExpressionNode> = new Set()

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

    const allNodeSet = new Set(this.frame.trail)
    const topLevel = this.frame.trail.filter((n) => {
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