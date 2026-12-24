import * as util from 'util'
import type { SandstoneCore } from '../../../../core/sandstoneCore'
import type { MathConditionNode } from '../MathConditionNode'
import { MathNode } from '../MathNode'
import {
  formatArgValue,
  formatMath,
  getIndent,
  MATH_NODE_DEFAULT_DEPTH,
} from '../inspectHelpers'
import { MathExpressionNode } from '../MathExpressionNode'
import type { Float, Integer } from '../handles'
import { MathContainerNode } from '../MathContainerNode'
import type { NBTByte, NBTDouble, NBTFloat, NBTInt, NBTShort } from '../../../../variables/nbt/NBTs'

/**
 * Shared base for `MathIfNode` / `MathElseIfNode` / `MathElseNode`.
 *
 * Mirrors `flow/if_else.ts#FlowClauseNode` semantics:
 *   - Links to the next clause via `nextFlowNode` for if→elseIf→else
 *     chains.
 *   - Body is populated by running the user callback inside its own
 *     `bodyFrame`.
 *   - `_isElseIf` flag distinguishes head-of-chain vs mid-chain
 */
export abstract class MathFlowClauseNode extends MathContainerNode {
  nextFlowNode?: MathFlowClauseNode

  _isElseIf = false

  isEmpty() {
    return this.body.length === 0 && this.bodyFrame.createdNodeCount === 0
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    const repr = this.inspectClassName
    const indent = getIndent(options)
    const children: unknown[] = []
    if ('condition' in this) {
      children.push(this.condition)
    }
    const bodyWithNext = this.nextFlowNode ? [...this.body, this.nextFlowNode] : this.body
    children.push(...bodyWithNext)
    return formatMath(
      this._isElseIf ? `${repr} (continuation)` : repr,
      undefined,
      children,
      depth,
      indent,
    )
  }
}

export class MathIfNode extends MathFlowClauseNode {
  static is(node: unknown): node is MathIfNode {
    return node instanceof MathIfNode
  }

  override children(): MathNode[] {
    return [this.condition, ...this.body]
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly condition: MathConditionNode,
    /**
     * The body callback.
     * 
     * Optional because `_.if(cond)` with no body is a valid form when `.return(...)` is chained.
     */
    callback?: () => void,
  ) {
    super(sandstoneCore)
    this.adoptChildren([condition])
    if (callback) {
      this.generateBody(callback)
    }

    const outer = this.frame.container
    if (outer !== this) {
      outer.append(this)
    }

    if (callback && this.isEmpty()) {
      throw new Error(
        'Math if body is empty. Add at least one statement, or remove the branch.',
      )
    }
  }
}

export class MathElseIfNode extends MathFlowClauseNode {
  static is(node: unknown): node is MathElseIfNode {
    return node instanceof MathElseIfNode
  }

  override children(): MathNode[] {
    return [this.condition, ...this.body]
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly condition: MathConditionNode,
    callback: () => void,
  ) {
    super(sandstoneCore)
    this.adoptChildren([condition])
    this._isElseIf = true
    this.generateBody(callback)

    if (this.isEmpty()) {
      throw new Error(
        'Math elseIf body is empty. Add at least one statement, or remove the branch.',
      )
    }
  }
}

export class MathElseNode extends MathFlowClauseNode {
  static is(node: unknown): node is MathElseNode {
    return node instanceof MathElseNode
  }

  constructor(sandstoneCore: SandstoneCore, callback: () => void) {
    super(sandstoneCore)
    this.generateBody(callback)
  }
}

export type MathReturnInput = Float | Integer | Record<string, Float | Integer>
export type MathReturnSnapshot = MathExpressionNode | Record<string, MathExpressionNode>

export function snapshotMathValue(v: MathReturnInput): MathReturnSnapshot {
  return snapshotValue(v) as MathReturnSnapshot
}

function snapshotValue(v: unknown): unknown {
  if (v === null || v === undefined) return v
  if (Array.isArray(v)) return v.map((x) => snapshotValue(x))
  if (typeof v === 'object') {
    const handleLike = v as { node?: unknown, [k: string]: unknown }
    if (
      handleLike.node !== undefined
      && typeof handleLike.node === 'object'
      && handleLike.node !== null
    ) {
      return handleLike.node
    }
    const result: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      result[k] = snapshotValue(val)
    }
    return result
  }
  return v
}

export class MathReturnNode extends MathNode {
  static is(node: unknown): node is MathReturnNode {
    return node instanceof MathReturnNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    public value: MathReturnSnapshot,
  ) {
    super(sandstoneCore)
    this.adoptChildren(this.children())
  }

  override children(): MathNode[] {
    if (MathExpressionNode.is(this.value)) return [this.value]
    return Object.values(this.value).filter((value): value is MathExpressionNode =>
      MathExpressionNode.is(value))
  }

  override rebuild(children: readonly MathNode[]): MathReturnNode {
    if (MathExpressionNode.is(this.value)) {
      return new MathReturnNode(this.sandstoneCore, children[0] as MathExpressionNode)
    }
    const value: Record<string, MathNode> = { ...this.value }
    let i = 0
    for (const key of Object.keys(value)) {
      if (MathExpressionNode.is(value[key])) value[key] = children[i++]
    }
    return new MathReturnNode(this.sandstoneCore, value as MathReturnSnapshot)
  }

  override replaceChildren(children: readonly MathNode[]): this {
    if (MathExpressionNode.is(this.value)) {
      this.value = children[0] as MathExpressionNode
    } else {
      const value: Record<string, MathNode> = { ...this.value }
      let i = 0
      for (const key of Object.keys(value)) {
        if (MathExpressionNode.is(value[key])) value[key] = children[i++]
      }
      this.value = value as MathReturnSnapshot
    }
    this.adoptChildren(this.children())
    return this
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    const v = this.value as unknown
    let valueText: string
    // TODO: Determine whether we have or can make shared helper methods for doing this kinda stuff that would reduce code across flow/math
    if (
      v !== null &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Object.getPrototypeOf(v) === Object.prototype
    ) {
      const parts = Object.entries(v as Record<string, unknown>).map(
        ([k, val]) => `${k}: ${formatArgValue(val as Parameters<typeof formatArgValue>[0])}`,
      )
      valueText = `{${parts.join(', ')}}`
    } else {
      valueText = formatArgValue(v as Parameters<typeof formatArgValue>[0])
    }
    return `${getIndent(options)}${this.inspectClassName}(value=${valueText})`
  }
}

export type MathCaseValue = Float | Integer | number | NBTInt | NBTFloat | NBTDouble

export class MathStaticCaseNode extends MathContainerNode {
  static is(node: unknown): node is MathStaticCaseNode {
    return node instanceof MathStaticCaseNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly caseValue: MathCaseValue,
    callback: () => void,
  ) {
    super(sandstoneCore)
    this.generateBody(callback)
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    const cv = this.caseValue
    const caseStr = typeof cv === 'number'
      ? JSON.stringify(cv)
      : (cv as { node?: MathExpressionNode })?.node !== undefined
        ? '<expr>'
        : String(cv)
    return formatMath(this.inspectClassName, `case=${caseStr}`, this.body, depth, getIndent(options), this)
  }
}

export class MathConditionCaseNode extends MathContainerNode {
  static is(node: unknown): node is MathConditionCaseNode {
    return node instanceof MathConditionCaseNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly conditionCallback: (value: Float | Integer) => MathConditionNode,
    callback: () => void,
  ) {
    super(sandstoneCore)
    this.generateBody(callback)
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this.body, depth, getIndent(options), this)
  }
}

export class MathDefaultCaseNode extends MathContainerNode {
  static is(node: unknown): node is MathDefaultCaseNode {
    return node instanceof MathDefaultCaseNode
  }

  constructor(sandstoneCore: SandstoneCore, callback: () => void) {
    super(sandstoneCore)
    this.generateBody(callback)
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this.body, depth, getIndent(options), this)
  }
}

/**
 * `_.while(condition, callback)` AND `_.for(initial, end, iterate, cb)`
 *
 * Both forms store a `condition: MathConditionNode` directly:
 *   - `while`: condition passed straight in.
 *   - `for`: `end(stubIterator)` invoked at construction, producing a
 *     condition that references the stub iterator. The lowerer substitutes
 *     the real iterator per iteration.
 *
 * Math loops are always unrolled into straight-line flow. `analyseLoop`
 * (`visitors/mathLoopAnalysis.ts`) statically derives the iteration count
 * and refuses uncountable loops; the cap is `MAX_LOOP_ITERATIONS` (100).
 * A dynamic bound is accepted only when `and`-ed with a static bound that
 * caps the count.
 *
 * The cap is a SIZE limit, not a speed tradeoff: an unrolled body lands in
 * the provider tree, and MC's JSON parser refuses nesting deeper than 255
 * levels. The cost per iteration depends on body shape:
 *
 * | body shape                            | levels/op | ceiling |
 * |---------------------------------------|-----------|---------|
 * | `acc + 1`, flattened to one n-ary add | 0         | none    |
 * | `acc + 1`, stacked one add per op     | 2         | 127     |
 * | `acc * 2 + 3`, mixed ops               | 4         | 61      |
 *
 * A same-op body flattens to a single n-ary provider whose depth does not
 * grow with the iteration count (verified to 4096), so it has no ceiling.
 *
 * Body callback receives the handle the condition was written against.
 * There is no `break` nor `continue`; a loop only ends when its condition
 * fails. A `return` inside a loop is refused.
 */
export class MathLoopNode extends MathContainerNode {
  static is(node: unknown): node is MathLoopNode {
    return node instanceof MathLoopNode
  }

  readonly condition: MathConditionNode

  /** `for` only */
  readonly iterator?: Float | Integer

  /** `for` only */
  readonly initial?: number | Float | Integer | NBTByte | NBTShort | NBTInt | NBTFloat | NBTDouble

  /** `for` only */
  readonly iterate?: (iterator: Float | Integer) => Float | Integer

  constructor(
    sandstoneCore: SandstoneCore,
    params: {
      condition: MathConditionNode
      initial?: number | Float | Integer | NBTByte | NBTShort | NBTInt | NBTFloat | NBTDouble
      iterate?: (iterator: Float | Integer) => Float | Integer
      iterator?: Float | Integer
    },
    callback: () => void,
  ) {
    super(sandstoneCore)
    this.condition = params.condition
    this.adoptChildren([params.condition])
    this.initial = params.initial
    this.iterate = params.iterate
    this.iterator = params.iterator
    this.generateBody(callback)
    const outer = this.frame.container
    if (outer !== this) {
      outer.append(this)
    }
    if (this.body.length === 0 && this.bodyFrame.createdNodeCount === 0) {
      throw new Error('Math loop body is empty. Add at least one statement.')
    }
  }

  override children(): MathNode[] {
    return [this.condition, ...this.body]
  }

  isFor(): boolean {
    return this.iterator !== undefined
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(
      this.inspectClassName,
      `for=${this.isFor()}`,
      [this.condition, ...this.body],
      depth,
      getIndent(options),
    this
    )
  }
}

/**
 * `MathSwitchNode` holds the structure (dispatch value + case list +
 * optional default). Constructor runs each case callback in its own
 * `bodyFrame` so case bodies can nest without leaking context.
 *
 * **Multi-output semantics.** When the math function has multiple
 * outputs (record schema), each output field gets its OWN
 * `number_dispatcher` / independent switch-case. The
 * lowerer walks this node per output field, decomposing each
 * `MathReturnNode`'s value record and routing each field to its
 * provider's case list.
 *
 * **Lowerer strategies**:
 *
 *   - **Inline pure**: case conditions are pure provider comparisons
 *     (`dispatch == value` for static, or a LootCondition built from
 *     the user's condition callback for condition-cases). Folds
 *     directly into `number_dispatcher` cases. Zero mcfunction.
 *
 *   - **Mixed**: case conditions require imperative eval (mutations,
 *     mutable state reads). Lowerer emits an mcfunction using
 *     SandstoneFlow's `execute if/unless` to gate which case value to
 *     write to a storage path; `number_dispatcher` provider reads
 *     that path via `storage` providers.
 *
 *   - **Full flow-style mcfunction**: switch has too many cases,
 *     conditions can't cleanly inline, or case bodies mutate state
 *     that downstream steps depend on. Lowerer converts the entire
 *     chain into a SandstoneFlow mcfunction that mirrors the
 *     dispatch via `execute if score ... matches ... run ...`,
 *     stores ONE value, and the provider is a simple `storage`
 *     reader.
 *
 * **Lowerer walk** for the Inline strategy, per output field:
 *   - Each `staticCases` entry → one case. Static `caseValue = X` →
 *     case condition is `dispatch == X` (inline `float_value_check` /
 *     `integer_value_check`). Case value = the case's return value's
 *     field for that output.
 *   - Each `conditionCases` entry → invokes `conditionCallback(dispatch)`
 *     to get a `MathConditionNode` (inline LootCondition), and its
 *     return's field becomes the case value.
 *   - `defaultCase` body → `default` branch.
 *   - No `defaultCase` → `default` omitted.
 */
export class MathSwitchNode extends MathContainerNode {
  static is(node: unknown): node is MathSwitchNode {
    return node instanceof MathSwitchNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly dispatchValue: Float | Integer | MathExpressionNode,
    readonly staticCases: MathStaticCaseNode[],
    readonly conditionCases: MathConditionCaseNode[],
    readonly defaultCase: MathDefaultCaseNode | undefined,
  ) {
    super(sandstoneCore)
    this.adoptChildren([
      this.getDispatchNode(),
      ...this.staticCases,
      ...this.conditionCases,
      this.defaultCase,
    ])
    const outer = this.frame.container
    if (outer !== this) {
      outer.append(this)
    }
  }

  getDispatchNode(): MathExpressionNode {
    return MathExpressionNode.is(this.dispatchValue)
      ? this.dispatchValue
      : this.dispatchValue.node
  }

  override children(): MathNode[] {
    return [
      this.getDispatchNode(),
      ...this.staticCases,
      ...this.conditionCases,
      ...this.defaultCase ? [this.defaultCase] : [],
    ]
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    const dispatchNode = MathExpressionNode.is(this.dispatchValue) ? undefined : this.getDispatchNode()
    const children: unknown[] = []
    if (dispatchNode) children.push(dispatchNode)
    for (const c of this.staticCases) children.push(c)
    for (const c of this.conditionCases) children.push(c)
    if (this.defaultCase) children.push(this.defaultCase)
    return formatMath(this.inspectClassName, undefined, children, depth, getIndent(options), this)
  }
}