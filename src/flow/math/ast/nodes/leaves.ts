import type { SandstoneCore } from '../../../../core/sandstoneCore'
import * as util from 'util'
import type { DataPointClass } from '../../../../variables/Data'
import { NBTByte, NBTDouble, NBTFloat, NBTInt, NBTShort } from '../../../../variables/nbt/NBTs'
import type { Score } from '../../../../variables/Score'
import { formatMathLeaf, getIndent, MATH_NODE_DEFAULT_DEPTH } from '../inspectHelpers'
import type { MathKind } from '../MathExpressionNode'
import { MathExpressionNode } from '../MathExpressionNode'
import type { MathNode } from '../MathNode'

export function validateInt32(value: number): number {
  if (value < -2147483648 || value > 2147483647) {
    throw new Error(
      `Math: the integer value ${value} is out of the 32 bit range.`,
    )
  }
  return value
}

export class LiteralNode extends MathExpressionNode {
  static is(node: unknown): node is LiteralNode {
    return node instanceof LiteralNode
  }
  constructor(
    sandstoneCore: SandstoneCore,
    readonly value: number,
    readonly kind: MathKind = 'float',
  ) {
    super(sandstoneCore)
    if (kind === 'integer') {
      if (!Number.isInteger(value)) {
        throw new Error(
          `Math: ${value} is not a whole number. An integer chain can't use a fractional literal.`,
        )
      }
      validateInt32(value)
    }
  }

  /** @internal */
  evaluateAsConstant(): number {
    return this.value
  }

  override getInputShapeKey(): string {
    return `literal:${this.kind}:${this.value}`
  }

  /** @internal */
  getStructuralKey(): string {
    return `Literal(${this.kind}:${this.value})`
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [
      ['value', this.value],
      ['kind', this.kind],
    ], getIndent(options), this)
  }
}

/**
 * An NBT numeric primitive usable as a math operand.
 */
export type NBTNumericOperand = NBTInt | NBTByte | NBTShort | NBTFloat | NBTDouble

export function isNBTNumericOperand(value: unknown): value is NBTNumericOperand {
  return value instanceof NBTInt
    || value instanceof NBTByte
    || value instanceof NBTShort
    || value instanceof NBTFloat
    || value instanceof NBTDouble
}

export function nbtOperandKind(nbt: NBTNumericOperand): MathKind {
  return nbt instanceof NBTInt || nbt instanceof NBTByte || nbt instanceof NBTShort
    ? 'integer'
    : 'float'
}

export function nbtOperandToLiteral(core: SandstoneCore, nbt: NBTNumericOperand): LiteralNode {
  return new LiteralNode(core, Number(nbt.value), nbtOperandKind(nbt))
}

export class LoopIteratorNode extends MathExpressionNode {
  static is(node: unknown): node is LoopIteratorNode {
    return node instanceof LoopIteratorNode
  }

  readonly kind: MathKind

  /**
   * The iterator's value, when the analysis has bound it to a
   * specific iteration. Otherwise is `undefined` (the node is
   * not a constant on its own).
   */
  boundValue: number | undefined = undefined

  constructor(sandstoneCore: SandstoneCore, kind: MathKind = 'float') {
    super(sandstoneCore)
    this.kind = kind
  }

  /** @internal */
  evaluateAsConstant(): number | undefined {
    return this.boundValue
  }

  /** @internal */
  getStructuralKey(): string {
    return `LoopIterator(${this.kind})`
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [['kind', this.kind]], getIndent(options), this)
  }
}

/**
 * Snapshot of another expression node. Created when the user does
 * `_.float(x)` where `x` is already a `Float`; the new handle wraps a
 * `CopyNode` pointing at `x.node` at copy time, not at `x` itself.
 *
 * After the copy:
 *   - The new handle's mutations (`add`/`subtract`/`multiply`/...)
 *     allocate fresh expression nodes; the original handle's `node`
 *     reference is replaced by its own mutations and stops being
 *     shared. The two handles diverge at their roots.
 *   - The original handle's mutations (`x.add(5)`) replace `x.node`
 *     with a new root but the copy's `CopyNode.source` still points
 *     at the original root AT COPY TIME, which becomes orphaned. The
 *     copy is unaffected by subsequent original mutations.
 *
 * Effectively: copy = snapshot. Independent handle, shared sub-AST
 * only at the moment of capture.
 *
 * Shallow snapshot: subexpressions referenced by the copied tree may
 * still be shared with the original (rare in practice; not worth a
 * deep-clone pass). If a user mutates a sub-handle that BOTH the
 * original and the copy reference, the change propagates to bot, which
 * is an intentional limitation.
 */
export class CopyNode extends MathExpressionNode {
  static is(node: unknown): node is CopyNode {
    return node instanceof CopyNode
  }

  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    public source: MathExpressionNode,
  ) {
    super(sandstoneCore)
    this.kind = source.kind
    this.adoptChildren([source])
  }

  override children(): MathNode[] {
    return [this.source]
  }

  override rebuild(children: readonly MathNode[]): CopyNode {
    return new CopyNode(this.sandstoneCore, children[0] as MathExpressionNode)
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.source = children[0] as MathExpressionNode
    this.adoptChildren([this.source])
    return this
  }

  /** @internal */
  evaluateAsConstant(): number | undefined {
    return this.source.evaluateAsConstant()
  }

  /** @internal */
  getStructuralKey(): string {
    return `Copy:${this.source.getStructuralKey()}`
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [
      ['kind', this.kind],
      ['source', this.source],
    ], getIndent(options), this)
  }
}

export class StorageRefNode extends MathExpressionNode {
  static is(node: unknown): node is StorageRefNode {
    return node instanceof StorageRefNode
  }

  readonly kind: MathKind

  /**
   * Mutable: the compiler rewrites this in-place for multi-call math
   * to point each input's `StorageRefNode` at the shared input
   * address (instead of the caller's per-invocation DataPoint).
   * `buildPlan` mutates `target.dataPoint = sharedDp` before chain
   * analysis runs so every read lands on the same path the bridge's
   * per-call `set from <caller> → shared` copy writes.
   */
  dataPoint: DataPointClass

  constructor(
    sandstoneCore: SandstoneCore,
    dataPoint: DataPointClass,
    kind: MathKind = 'float',
  ) {
    super(sandstoneCore)
    this.kind = kind
    this.dataPoint = dataPoint
  }

  targetPath() {
    const dp = this.dataPoint
    const target = typeof dp.currentTarget === 'string'
      ? dp.currentTarget
      : JSON.stringify(dp.currentTarget)
    const path = typeof dp.path === 'string' ? dp.path : JSON.stringify(dp.path)
    return [target, path]
  }

  override getInputShapeKey(): string {
    return `storage:${this.kind}`
  }

  getStructuralKey(): string {
    if (this.inputSlot !== undefined) return `Input(${this.kind}:${this.inputSlot})`
    return `StorageRef:${this.kind}:${this.targetPath().join(':')}`
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    const dp = this.dataPoint
    const [target, path] = this.targetPath()
    return formatMathLeaf(this.inspectClassName, [
      ['kind', this.kind],
      ['type', dp.type ?? 'unknown'],
      ['target', target],
      ['path', path],
    ], getIndent(options), this)
  }
}

export class ScoreboardRefNode extends MathExpressionNode {
  static is(node: unknown): node is ScoreboardRefNode {
    return node instanceof ScoreboardRefNode
  }

  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    public score: Score,
    kind: MathKind = 'integer',
  ) {
    super(sandstoneCore)
    this.kind = kind
  }

  objectiveTarget() {
    return [this.score.objective, this.score.target]
  }

  override getInputShapeKey(): string {
    return `score:${this.kind}`
  }

  /** @internal */
  getStructuralKey(): string {
    if (this.inputSlot !== undefined) return `Input(${this.kind}:${this.inputSlot})`
    return `ScoreboardRef:${this.objectiveTarget().join(':')}`
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [
      ['kind', this.kind],
      ['objective', this.score.objective],
      ['score', this.score.target],
    ], getIndent(options), this)
  }
}

export class RandomNode extends MathExpressionNode {
  static is(node: unknown): node is RandomNode {
    return node instanceof RandomNode
  }

  readonly kind: MathKind

  readonly result: 'float' | 'integer'

  constructor(
    sandstoneCore: SandstoneCore,
    public min: MathExpressionNode | undefined,
    public max: MathExpressionNode | undefined,
    result: 'float' | 'integer' = 'float',
  ) {
    super(sandstoneCore)
    this.result = result
    const boundsKind: MathKind =
      min?.kind === 'integer' && max?.kind === 'integer' ? 'integer' : 'float'
    this.kind = result === 'integer' || boundsKind === 'integer' ? 'integer' : 'float'
    this.adoptChildren([min, max])
  }

  override children(): MathNode[] {
    const children: MathNode[] = []
    if (this.min) children.push(this.min)
    if (this.max) children.push(this.max)
    return children
  }

  private boundsFrom(children: readonly MathNode[]): {
    min: MathExpressionNode | undefined,
    max: MathExpressionNode | undefined,
  } {
    let i = 0
    const min = this.min ? children[i++] as MathExpressionNode : undefined
    const max = this.max ? children[i++] as MathExpressionNode : undefined
    return { min, max }
  }

  override rebuild(children: readonly MathNode[]): RandomNode {
    const { min, max } = this.boundsFrom(children)
    return new RandomNode(this.sandstoneCore, min, max, this.result)
  }

  override replaceChildren(children: readonly MathNode[]): this {
    const { min, max } = this.boundsFrom(children)
    this.min = min
    this.max = max
    this.adoptChildren([this.min, this.max])
    return this
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [
      ['kind', this.kind],
      ['min', this.min],
      ['max', this.max],
    ], getIndent(options), this)
  }
}

export class PickNode extends MathExpressionNode {
  static is(node: unknown): node is PickNode {
    return node instanceof PickNode
  }

  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    public entries: Array<{
      value: MathExpressionNode
      weight: MathExpressionNode | number
    }>,
  ) {
    super(sandstoneCore)
    if (entries.length === 0) {
      throw new Error('PickNode: at least one entry required.')
    }
    this.kind = entries[0].value.kind
    this.adoptChildren(this.children())
  }

  override children(): MathNode[] {
    const children: MathNode[] = []
    for (const entry of this.entries) {
      children.push(entry.value)
      if (MathExpressionNode.is(entry.weight)) children.push(entry.weight)
    }
    return children
  }

  private entriesFrom(children: readonly MathNode[]): Array<{
    value: MathExpressionNode
    weight: MathExpressionNode | number
  }> {
    let i = 0
    return this.entries.map((entry) => ({
      value: children[i++] as MathExpressionNode,
      weight: MathExpressionNode.is(entry.weight)
        ? children[i++] as MathExpressionNode
        : entry.weight,
    }))
  }

  override rebuild(children: readonly MathNode[]): PickNode {
    return new PickNode(this.sandstoneCore, this.entriesFrom(children))
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.entries = this.entriesFrom(children)
    this.adoptChildren(this.children())
    return this
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [
      ['kind', this.kind],
      ['entries', this.entries.length],
    ], getIndent(options), this)
  }
}

export class EnchantmentLevelNode extends MathExpressionNode {
  static is(node: unknown): node is EnchantmentLevelNode {
    return node instanceof EnchantmentLevelNode
  }

  readonly kind: MathKind = 'float'

  constructor(sandstoneCore: SandstoneCore) {
    super(sandstoneCore)
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [['kind', this.kind]], getIndent(options), this)
  }
}

export class EnvironmentAttributeNode extends MathExpressionNode {
  static is(node: unknown): node is EnvironmentAttributeNode {
    return node instanceof EnvironmentAttributeNode
  }

  readonly kind: MathKind = 'float'

  constructor(sandstoneCore: SandstoneCore) {
    super(sandstoneCore)
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [['kind', this.kind]], getIndent(options), this)
  }
}