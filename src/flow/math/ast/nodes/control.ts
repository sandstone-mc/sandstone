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
import { MathFunctionNode } from '../MathFunctionNode'
import { MathContainerNode } from '../MathContainerNode'
import type { NBTByte, NBTDouble, NBTFloat, NBTInt, NBTShort } from '../../../../variables/nbt/NBTs'

/**
 * The math function that owns the current math context.
 *
 * The math stack holds the math function at its BOTTOM and the nested
 * containers (branch bodies, case bodies) on top of it. A nested
 * container's stack top is therefore NOT the math function, the
 * owner is found by scanning DOWN the stack to the container that
 * carries the node trail (`allNodes`), which only the math function
 * has.
 */
function enclosingMathFunction(sandstoneCore: SandstoneCore): MathFunctionNode {
  const stack = sandstoneCore.mathStack
  for (let i = stack.length - 1; i >= 0; i--) {
    const candidate = stack[i]
    if (MathFunctionNode.is(candidate)) {
      return candidate
    }
  }
  throw new Error(
    'Math: a branch or a case body must be created inside a `_.Math(...)` block.',
  )
}

/**
 * Shared base for `MathIfNode` / `MathElseIfNode` / `MathElseNode`.
 *
 * Mirrors `flow/if_else.ts#FlowClauseNode` semantics:
 *   - Tracks `parentMathFunction` (the enclosing `MathFunctionNode`).
 *   - Links to the next clause via `nextFlowNode` for if→elseIf→else
 *     chains.
 *   - Body is populated by running the user callback inside
 *     `parentMathFunction.balanceContext(this, callback)` so any
 *     accidentally-pushed nested contexts (rare in math DSL but possible
 *     if a condition side-effect runs side AST work) pop back cleanly.
 *   - _isElseIf` flag distinguishes head-of-chain vs mid-chain
 */
export abstract class MathFlowClauseNode extends MathContainerNode {
  parentMathFunction: MathFunctionNode

  nextFlowNode?: MathFlowClauseNode

  _isElseIf = false

  constructor(sandstoneCore: SandstoneCore) {
    super(sandstoneCore)
    this.initTrail()
    this.parentMathFunction = enclosingMathFunction(sandstoneCore)
  }

  isEmpty() {
    return this.body.length === 0 && this.createdNodeCount === 0
  }

  append = (...nodes: MathNode[]) => {
    this.body.push(...nodes)
    return nodes.length === 1 ? nodes[0] : nodes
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
    this.condition.parent = this
    if (callback) {
      this.parentMathFunction.balanceContext(this, callback)
    }

    const outer = sandstoneCore.mathStack[sandstoneCore.mathStack.length - 1]
    if (outer && outer !== this) {
      outer.append(this)
    }

    if (callback && this.isEmpty()) {
      throw new Error(
        'Math if body is empty. Add at least one statement, or remove the branch.',
      )
    }
  }

  /**
   * Lowering strategy:
   *
   *   - **Inline pure**: condition is a pure comparison of provider
   *     values (e.g., `x['=='](5)`). Lowerer folds this into a
   *     `number_dispatcher` case with the condition as inline
   *     LootCondition JSON. Zero mcfunction commands.
   *
   *   - **Mixed**: condition requires imperative setup (mutations,
   *     reads of mutable state). Lowerer emits a small mcfunction that
   *     uses SandstoneFlow's `execute if/unless` style to evaluate
   *     the condition imperatively, writes the matched case value to
   *     a storage path, and the `number_dispatcher` provider reads
   *     that path via a `storage` provider. Imperative gate, lazy
   *     read.
   *
   *   - **Full flow-style mcfunction**: flow is too deep / too many
   *     combinators / intermediates shared with downstream steps that
   *     need mcfunction-side state. Lowerer converts the entire
   *     `_.if`/`_.elseIf`/`_.else` chain into a SandstoneFlow
   *     mcfunction that mirrors the same logic via `execute if/unless`,
   *     stores ONE value, and the provider is a simple `storage`
   *     reader.
   *
   * The lowerer picks based on: // TODO: Verify
   *   1. **What conditions run**: pure provider comparisons inline;
   *      anything with side effects forces at least Mixed.
   *   2. **How complex the flow is**: nested `and`/`or`/`not` chains
   *      that can't be expressed as inline LootCondition push toward
   *      Full flow-style.
   *   3. **How intermediates are used**: if a case body writes to NBT
   *      or scores that other steps (downstream provider evaluations
   *      or subsequent mcfunction commands) depend on, the compiler
   *      must materialize those writes in an mcfunction so the order
   *      is deterministic.
   */
  getValue() {
    return {
      type: 'MathIf',
      isElseIf: this._isElseIf,
      condition: this.condition.getValue(),
      body: this.body.map((n) => n.getValue()),
    }
  }
}

export class MathElseIfNode extends MathFlowClauseNode {
  static is(node: unknown): node is MathElseIfNode {
    return node instanceof MathElseIfNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly condition: MathConditionNode,
    callback: () => void,
  ) {
    super(sandstoneCore)
    this._isElseIf = true
    this.parentMathFunction.balanceContext(this, callback)

    if (this.isEmpty()) {
      throw new Error(
        'Math elseIf body is empty. Add at least one statement, or remove the branch.',
      )
    }
  }

  getValue() {
    return {
      type: 'MathElseIf',
      condition: this.condition.getValue(),
      body: this.body.map((n) => n.getValue()),
    }
  }
}

export class MathElseNode extends MathFlowClauseNode {
  static is(node: unknown): node is MathElseNode {
    return node instanceof MathElseNode
  }

  constructor(sandstoneCore: SandstoneCore, callback: () => void) {
    super(sandstoneCore)
    this.parentMathFunction.balanceContext(this, callback)
  }

  getValue() {
    return {
      type: 'MathElse',
      body: this.body.map((n) => n.getValue()),
    }
  }
}

// TODO: Types
export function snapshotMathValue(v: unknown): unknown {
  if (v === null || v === undefined) return v
  if (Array.isArray(v)) return v.map((x) => snapshotMathValue(x))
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
      result[k] = snapshotMathValue(val)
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
    public value: Float | Integer | Record<string, Float | Integer> | unknown,
  ) {
    super(sandstoneCore)
  }

  getValue() {
    return {
      type: 'MathReturn',
      value: typeof this.value === 'object' && this.value !== null && 'getValue' in this.value
        ? (this.value as { getValue: () => unknown }).getValue()
        : this.value,
    }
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

  parentMathFunction: MathFunctionNode

  constructor(
    sandstoneCore: SandstoneCore,
    readonly caseValue: MathCaseValue,
    callback: () => void,
  ) {
    super(sandstoneCore)
    this.initTrail()
    this.parentMathFunction = enclosingMathFunction(sandstoneCore)
    this.parentMathFunction.balanceContext(this, callback)
  }

  getValue() {
    return {
      type: 'MathCase',
      caseValue: typeof this.caseValue === 'object' && this.caseValue !== null && 'node' in this.caseValue
        ? (this.caseValue as { node: MathExpressionNode }).node.getValue()
        : this.caseValue,
      body: this.body.map((n) => n.getValue()),
    }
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

  parentMathFunction: MathFunctionNode

  constructor(
    sandstoneCore: SandstoneCore,
    readonly conditionCallback: (value: Float | Integer) => MathConditionNode,
    callback: () => void,
  ) {
    super(sandstoneCore)
    this.initTrail()
    this.parentMathFunction = enclosingMathFunction(sandstoneCore)
    this.parentMathFunction.balanceContext(this, callback)
  }

  getValue() {
    return {
      type: 'MathConditionCase',
      body: this.body.map((n) => n.getValue()),
    }
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this.body, depth, getIndent(options), this)
  }
}

export class MathDefaultCaseNode extends MathContainerNode {
  static is(node: unknown): node is MathDefaultCaseNode {
    return node instanceof MathDefaultCaseNode
  }

  parentMathFunction: MathFunctionNode

  constructor(sandstoneCore: SandstoneCore, callback: () => void) {
    super(sandstoneCore)
    this.initTrail()
    this.parentMathFunction = enclosingMathFunction(sandstoneCore)
    this.parentMathFunction.balanceContext(this, callback)
  }

  getValue() {
    return {
      type: 'MathDefaultCase',
      body: this.body.map((n) => n.getValue()),
    }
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
 *     condition that references the stub iterator. Lowerer substitutes
 *     the real iterator per iteration (literal per copy for unroll;
 *     score-backed handle for recursive).
 *
 * Two lowering strategies (lowerer picks, same for both kinds):
 *
 *   - **Statically rollable**: when the loop bounds are literal numbers
 *     (or score reads at compile time) AND the iteration count is
 *     reasonable (configurable cap, default ~256), the lowerer unfolds
 *     the body N times inline. No mcfunction emitted; pure provider
 *     graph. Best when the loop bounds are known (`for(let i = 0; i < 10;
 *     i++)` over a constant range).
 *
 *   - **mcfunction-backed**: when bounds are dynamic (depend on other
 *     provider results) OR exceed the unroll cap.
 *
 * Body callback receives the handle the condition was written against. 
 * There is no `break` nor `continue`; a loop only ends when its condition fails.
 */
export class MathLoopNode extends MathContainerNode {
  static is(node: unknown): node is MathLoopNode {
    return node instanceof MathLoopNode
  }

  /**
   * Maximum iteration count that the lowerer will statically unroll.
   * Beyond this, the lowerer falls back to a recursive mcfunction.
   * Default 10. Override via `setMaxUnrollCount()`.
   *
   * ## The binding constraint is provider JSON depth, not this count
   *
   * Measured on the integrated server: an unrolled body is *always*
   * faster than the recursive lowering (1.7× at 1 iteration, 72× at
   * 1024). The recursive path pays a function call and a scoreboard
   * bump per iteration on top of the storage round-trip both paths
   * share. So the cap is not a speed tradeoff.
   *
   * The cost per iteration depends on the body shape, so the lowerer
   * must budget on the compiled tree's depth rather than on a fixed
   * iteration count:
   *
   * | body shape                            | levels/op | ceiling |
   * |---------------------------------------|-----------|---------|
   * | `acc + 1`, flattened to one n-ary add | 0         | none    |
   * | `acc + 1`, stacked one add per op     | 2         | 127     |
   * | `acc * 2 + 3`, mixed ops               | 4         | 61      |
   *
   * A same-op body flattens to a single n-ary provider whose depth
   * does not grow with the iteration count at all (verified to 4096),
   * so it has no ceiling.
   */
  static MAX_UNROLL_COUNT = 10

  /** @internal */
  static setMaxUnrollCount(n: number): void {
    MathLoopNode.MAX_UNROLL_COUNT = n
  }

  parentMathFunction: MathFunctionNode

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
    this.initTrail()
    this.parentMathFunction = enclosingMathFunction(sandstoneCore)
    this.condition = params.condition
    this.condition.parent = this
    this.initial = params.initial
    this.iterate = params.iterate
    this.iterator = params.iterator
    this.parentMathFunction.balanceContext(this, callback)
    const outer = sandstoneCore.mathStack[sandstoneCore.mathStack.length - 1]
    if (outer && outer !== this) {
      outer.append(this)
    }
    if (this.body.length === 0 && this.createdNodeCount === 0) {
      throw new Error('Math loop body is empty. Add at least one statement.')
    }
  }

  isFor(): boolean {
    return this.iterator !== undefined
  }

  getStrategy(): 'unroll' | 'recursive' {
    if (this.canUnroll()) {
      return 'unroll'
    }
    return 'recursive'
  }

  /**
   * True if bounds are statically known and iteration count fits within `MAX_UNROLL_COUNT`.
   */
  canUnroll(): boolean {
    // TODO: Stub
    return false
  }

  iterationCount(): number | undefined {
    // TODO: Stub
    return undefined
  }

  /**
   * Helper for the unroll strategy. Returns `count` shallow clones of the body.
   */
  unrolledBodyCopies(count: number): MathNode[][] {
    // TODO: Stub, real impl should deep-clone and rewrite the iterator.
    if (count < 0 || !Number.isInteger(count)) {
      throw new Error(`MathLoopNode.unrolledBodyCopies: count must be non-negative integer, got ${count}.`)
    }
    const copies: MathNode[][] = []
    for (let i = 0; i < count; i++) {
      copies.push(i === 0 ? [...this.body] : [])
    }
    return copies
  }

  /**
   * Helper for the recursive strategy.
   */
  recursiveFunctionName(): string {
    return `__math_loop_recursive_${this.parentMathFunction.resourceName ?? 'anon'}`
  }

  getValue() {
    return {
      type: 'MathLoop',
      hasIterator: this.isFor(),
      initial: this.initial !== undefined
        ? (typeof this.initial === 'number' ? this.initial : '<handle>')
        : undefined,
      strategy: this.getStrategy(),
      canUnroll: this.canUnroll(),
      iterationCount: this.iterationCount(),
      condition: this.condition.getValue(),
      body: this.body.map((n) => n.getValue()),
    }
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
 * optional default). Constructor runs each case callback via
 * `balanceContext` so case bodies can nest without leaking context.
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
    for (const c of this.staticCases) c.parent = this
    for (const c of this.conditionCases) c.parent = this
    if (this.defaultCase) this.defaultCase.parent = this
    const outer = sandstoneCore.mathStack[sandstoneCore.mathStack.length - 1]
    if (outer && outer !== this) {
      outer.append(this)
    }
  }

  getValue() {
    return {
      type: 'MathSwitch',
      dispatchValue: typeof this.dispatchValue === 'object' && this.dispatchValue !== null && 'node' in this.dispatchValue
        ? (this.dispatchValue as { node: MathExpressionNode }).node.getValue()
        : this.dispatchValue,
      staticCases: this.staticCases.map((c) => c.getValue()),
      conditionCases: this.conditionCases.map((c) => c.getValue()),
      defaultCase: this.defaultCase?.getValue(),
    }
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    const dispatchNode = MathExpressionNode.is(this.dispatchValue) ? undefined : this.dispatchValue.node
    const children: unknown[] = []
    if (dispatchNode) children.push(dispatchNode)
    for (const c of this.staticCases) children.push(c)
    for (const c of this.conditionCases) children.push(c)
    if (this.defaultCase) children.push(this.defaultCase)
    return formatMath(this.inspectClassName, undefined, children, depth, getIndent(options), this)
  }
}