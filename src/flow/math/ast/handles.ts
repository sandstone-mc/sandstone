import * as util from 'util'
import { DataPointClass, IntegerDataPointClass } from '../../../variables/Data'
import type { DataPointPickClass } from '../../../core/Macro'
import type { Score } from '../../../variables/Score'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MathKind } from './MathExpressionNode'
import { MathExpressionNode } from './MathExpressionNode'
import { BinaryOpNode, AggregateNode, UnaryOpNode } from './nodes/operators'
import type { BinaryOp, UnaryOp } from './nodes/operators'
import { LiteralNode } from './nodes/leaves'
import { isNBTNumericOperand, nbtOperandToLiteral } from './nodes/leaves'
import type { NBTNumericOperand } from './nodes/leaves'
import { CopyNode } from './nodes/leaves'
import { LoopIteratorNode } from './nodes/leaves'
import { ConversionNode } from './nodes/conversion'
import { StorageRefNode } from './nodes/leaves'
import { ScoreboardRefNode } from './nodes/leaves'
import { compare } from './nodes/conditions'
import type { ComparisonConditionNode } from './nodes/conditions'
import type { MathInvocationNode } from '../compile/MathInvocationNode'

const FloatBrand = Symbol.for('sandstone.math.FloatBrand')
const IntegerBrand = Symbol.for('sandstone.math.IntegerBrand')

interface FloatBranded {
  readonly [FloatBrand]: true
}

interface IntegerBranded {
  readonly [IntegerBrand]: true
}

export type FloatOperand = Float | Integer | number | NBTNumericOperand

export type IntegerOperand = Integer | Float | number | NBTNumericOperand

export abstract class BaseHandle {
  /** Mutable: Operator methods replace this on each mutation. */
  abstract node: MathExpressionNode

  /**
   * Immutable: the handle's original value at construction time
   * (`_.float(x)` → CopyNode, `_.float(5)` → LiteralNode, rebind from
   * a data point → StorageRefNode, etc.). N-ary aggregate methods
   * (`add`, `multiply`) reference this rather than `node` so each
   * chained operator produces a fresh aggregate rooted at the same
   * starting value rather than nesting into the prior aggregate.
   * Binary operators (sub/div/mod) and unary operators still read
   * `node` since they form a chain along the latest expression.
   */
  abstract startNode: MathExpressionNode

  abstract readonly kind: MathKind

  /**
   * True once this handle has been mutated at least once. Used by
   * the compiler to distinguish "user-bound" handles (which are
   * chained through mutator methods like `+=` / `/=`) from
   * throwaway handles (created inline as values via `_.modulo(...)`
   * etc.). Only mutated handles' `startNode`s become chain roots,
   * throwaway handles' startNodes remain in the flow trail for future
   * optimizations to repurpose, but aren't allocated their own
   * handle storage.
   *
   * Set on first `setNode` call. Before that, the handle is just a
   * reference to its starting expression; whether it becomes a chain
   * root depends on whether the user subsequently mutates it.
   */
  _wasMutated: boolean = false

  /**
   * Replace the wrapped expression node. Used by all mutating operator methods.
   */
  setNode(node: MathExpressionNode): void {
    this.node = node
    this._wasMutated = true
  }

  _registerHandleWithActiveFunction(): void {
    const stack = this.startNode.sandstoneCore.mathStack
    const frame = stack[stack.length - 1]
    if (frame?.isFunctionFrame()) {
      frame.function.startNodes.add(this.startNode)
    }
  }

  [util.inspect.custom]() {
    const v = this.node ?? this.startNode
    return util.inspect(v as Parameters<typeof util.inspect>[0])
  }
}

abstract class _RawNumericHandle extends BaseHandle {
  override node: MathExpressionNode
  override startNode: MathExpressionNode

  /**
   * Set by the math block's output visitor when this handle is one of
   * the math's output slots. Used by `data()` / `score()` to throw on
   * non-output handles (internal computation handles like `BinaryOpNode`).
   */
  _isOutput = false

  /**
   * The invocation producing this output, set by the math block's `__call__`. Lets
   * `data(target)` / `score(target)` redirect the result straight into a storage path / score
   * instead of materializing it in the block's default result storage first.
   */
  _invocation?: MathInvocationNode

  /** Name of the record field this handle is the output of, if any. */
  _outputField?: string

  constructor(node: MathExpressionNode) {
    super()
    this.node = node
    this.startNode = node
    this._registerHandleWithActiveFunction()
  }

  protected abstract resolveResultKind(operands: readonly MathExpressionNode[]): MathKind

  private appendAggregate(
    op: 'add' | 'mul',
    args: [FloatOperand | FloatOperand[]] | FloatOperand[],
  ): this {
    const inputs = args.flat().map((v) => toExpr(this.node.sandstoneCore, v, this.kind))
    this.setNode(
      new AggregateNode(
        this.node.sandstoneCore,
        op,
        [this.node, ...inputs],
        this.resolveResultKind(inputs),
      ),
    )
    return this
  }

  add(value: FloatOperand): this
  add(values: FloatOperand[]): this
  add(...values: FloatOperand[]): this
  add(...args: [FloatOperand | FloatOperand[]] | FloatOperand[]) {
    return this.appendAggregate('add', args)
  }

  subtract(value: FloatOperand): this {
    return this.applyBinary('sub', value)
  }

  multiply(value: FloatOperand): this
  multiply(values: FloatOperand[]): this
  multiply(...values: FloatOperand[]): this
  multiply(...args: [FloatOperand | FloatOperand[]] | FloatOperand[]) {
    return this.appendAggregate('mul', args)
  }

  protected applyBinary(op: BinaryOp, value: FloatOperand): this {
    const rhs = toExpr(this.node.sandstoneCore, value, this.kind)
    this.setNode(
      new BinaryOpNode(this.node.sandstoneCore, op, [this.node, rhs], this.resolveResultKind([rhs])),
    )
    return this
  }

  protected applyUnary(op: UnaryOp): this {
    this.setNode(new UnaryOpNode(this.node.sandstoneCore, op, this.node))
    return this
  }

  negate(): this {
    return this.applyUnary('negate')
  }

  abs(): this {
    return this.applyUnary('abs')
  }

  ['=='](other: number): ComparisonConditionNode
  ['=='](other: Float | Integer): ComparisonConditionNode
  ['=='](other: FloatOperand): ComparisonConditionNode {
    return this.equals(other)
  }

  ['!='](other: number): ComparisonConditionNode
  ['!='](other: Float | Integer): ComparisonConditionNode
  ['!='](other: FloatOperand): ComparisonConditionNode {
    return compare(this.node.sandstoneCore, '!=', this, other)
  }

  ['<'](other: number): ComparisonConditionNode
  ['<'](other: Float | Integer): ComparisonConditionNode
  ['<'](other: FloatOperand): ComparisonConditionNode {
    return compare(this.node.sandstoneCore, '<', this, other)
  }

  ['<='](other: number): ComparisonConditionNode
  ['<='](other: Float | Integer): ComparisonConditionNode
  ['<='](other: FloatOperand): ComparisonConditionNode {
    return compare(this.node.sandstoneCore, '<=', this, other)
  }

  ['>'](other: number): ComparisonConditionNode
  ['>'](other: Float | Integer): ComparisonConditionNode
  ['>'](other: FloatOperand): ComparisonConditionNode {
    return compare(this.node.sandstoneCore, '>', this, other)
  }

  ['>='](other: number): ComparisonConditionNode
  ['>='](other: Float | Integer): ComparisonConditionNode
  ['>='](other: FloatOperand): ComparisonConditionNode {
    return compare(this.node.sandstoneCore, '>=', this, other)
  }

  equals(other: FloatOperand): ComparisonConditionNode {
    return compare(this.node.sandstoneCore, '==', this, other)
  }
}

export class _RawFloatHandle extends _RawNumericHandle implements FloatBranded {
  readonly [FloatBrand]: true = true as const

  readonly kind: 'float' = 'float'

  protected override resolveResultKind(_operands: readonly MathExpressionNode[]): MathKind {
    return 'float'
  }

  divide(value: FloatOperand): this {
    return this.applyBinary('div', value)
  }

  modulo(value: FloatOperand): this {
    return this.applyBinary('mod', value)
  }

  ['*='](value: number): this
  ['*='](value: Float | Integer): this
  ['*='](value: FloatOperand): this {
    return this.multiply(value)
  }

  ['+='](value: number): this
  ['+='](value: Float | Integer): this
  ['+='](value: FloatOperand): this {
    return this.add(value)
  }

  ['-='](value: number): this
  ['-='](value: Float | Integer): this
  ['-='](value: FloatOperand): this {
    return this.subtract(value)
  }

  ['/='](value: number): this
  ['/='](value: Float | Integer): this
  ['/='](value: FloatOperand): this {
    return this.divide(value)
  }

  ['%='](value: number): this
  ['%='](value: Float | Integer): this
  ['%='](value: FloatOperand): this {
    return this.modulo(value)
  }

  ceil(): this {
    return this.applyUnary('ceil')
  }

  floor(): this {
    return this.applyUnary('floor')
  }

  round(): this {
    return this.applyUnary('round')
  }

  truncate(): this {
    return this.applyUnary('truncate')
  }

  sqrt(): this {
    return this.applyUnary('sqrt')
  }

  sin(): this {
    return this.applyUnary('sin')
  }

  cos(): this {
    return this.applyUnary('cos')
  }

  data(): DataPointClass
  /**
   * Land this output straight in `target` (a storage path) instead of materializing it in the
   * block's default result storage first: the compiler emits
   * `data modify <target> set compute default float <provider>`, one command per invocation, with
   * no intermediate copy. On a record output, this applies to the field this handle is the output of.
   */
  data(target: DataPointClass<'storage'>): DataPointClass<'storage'>
  data(target?: DataPointClass<'storage'>): DataPointClass {
    if (!this._isOutput) {
      throw new Error('FloatHandle.data() can only be called on output handles (use _.Math(...) output).')
    }
    // TODO: Coallesce if this ever matters
    if (!StorageRefNode.is(this.node)) {
      throw new Error(`FloatHandle.data(): expected output node to be StorageRefNode, got ${this.node.constructor.name}`)
    }
    if (target !== undefined) {
      if (!this._invocation) {
        throw new Error('FloatHandle.data(target): this output is not linked to a math block invocation.')
      }
      if (this._outputField !== undefined) {
        this._invocation.fieldDataTargets.set(this._outputField, target)
      } else {
        this._invocation.dataTarget = target
      }
      return target
    }
    return this.node.dataPoint
  }
}

export class _RawIntegerHandle extends _RawNumericHandle implements IntegerBranded {
  readonly [IntegerBrand]: true = true as const

  readonly kind: 'integer' = 'integer'

  protected override resolveResultKind(operands: readonly MathExpressionNode[]): MathKind {
    return resultKind(this.node.kind, operands)
  }

  divide(value: IntegerOperand, floored = true): this {
    return this.applyBinary(floored ? 'floor_div' : 'div', value)
  }

  modulo(value: IntegerOperand, floored = true): this {
    return this.applyBinary(floored ? 'floor_mod' : 'mod', value)
  }

  ['*='](value: number): this
  ['*='](value: Integer): this
  ['*='](value: IntegerOperand): this {
    return this.multiply(value)
  }

  ['+='](value: number): this
  ['+='](value: Integer): this
  ['+='](value: IntegerOperand): this {
    return this.add(value)
  }

  ['-='](value: number): this
  ['-='](value: Integer): this
  ['-='](value: IntegerOperand): this {
    return this.subtract(value)
  }

  ['/='](value: number, floored?: boolean): this
  ['/='](value: Integer, floored?: boolean): this
  ['/='](value: IntegerOperand, floored?: boolean): this {
    return this.divide(value, floored)
  }

  ['%='](value: number, floored?: boolean): this
  ['%='](value: Integer, floored?: boolean): this
  ['%='](value: IntegerOperand, floored?: boolean): this {
    return this.modulo(value, floored)
  }

  data(): IntegerDataPointClass
  /**
   * Land this output straight in `target` (a storage path) instead of materializing it in the
   * block's default result storage first: the compiler emits
   * `data modify <target> set compute default integer <provider>`, one command per invocation,
   * with no intermediate copy. On a record output, this applies to the field this handle is the
   * output of.
   */
  data(target: DataPointClass<'storage'>): DataPointClass<'storage'>
  data(target?: DataPointClass<'storage'>): IntegerDataPointClass | DataPointClass<'storage'> {
    if (!this._isOutput) {
      throw new Error('IntegerHandle.data() can only be called on output handles (use _.Math(...) output).')
    }
    // TODO: Coallesce if this ever matters
    if (!StorageRefNode.is(this.node)) {
      throw new Error(`IntegerHandle.data(): expected output node to be StorageRefNode, got ${this.node.constructor.name}`)
    }
    if (target !== undefined) {
      if (!this._invocation) {
        throw new Error('IntegerHandle.data(target): this output is not linked to a math block invocation.')
      }
      if (this._outputField !== undefined) {
        this._invocation.fieldDataTargets.set(this._outputField, target)
      } else {
        this._invocation.dataTarget = target
      }
      return target
    }
    return new IntegerDataPointClass(
      this.node.sandstoneCore.pack,
      'storage',
      this.node.dataPoint.currentTarget,
      this.node.dataPoint.path,
    )
  }

  score(): Score
  /**
   * Land this output straight in `target` instead of materializing it in
   * storage first: the compiler emits
   * `execute store result score <target> run compute default integer <provider>`,
   * one command per invocation. On a record output, this applies to the
   * field this handle is the output of.
   */
  score(target: Score): Score
  score(target?: Score): Score {
    if (!this._isOutput) {
      throw new Error('IntegerHandle.score() can only be called on output handles (use _.Math(...) output).')
    }
    // TODO: Coallesce if this ever matters
    if (!StorageRefNode.is(this.node)) {
      throw new Error(`IntegerHandle.score(): expected output node to be StorageRefNode, got ${this.node.constructor.name}`)
    }
    if (target !== undefined) {
      if (!this._invocation) {
        throw new Error(
          'IntegerHandle.score(target): this output is not linked to a math block invocation.',
        )
      }
      if (this._outputField !== undefined) {
        this._invocation.fieldScoreTargets.set(this._outputField, target)
      } else {
        this._invocation.scoreTarget = target
      }
      return target
    }
    const pack = this.node.sandstoneCore.pack
    const score = pack.Variable(undefined, this.node.dataPoint.path)
    score.set(this.node.dataPoint)
    return score
  }
}

export function toExpr(core: SandstoneCore, h: FloatOperand, kind: MathKind): MathExpressionNode {
  if (typeof h === 'number') {
    const lit = new LiteralNode(core, h, kind)
    lit.internal = true
    return lit
  }
  if (isNBTNumericOperand(h)) {
    const lit = nbtOperandToLiteral(core, h)
    lit.internal = true
    return lit
  }
  return h.node
}

function resultKind(receiver: MathKind, operands: readonly MathExpressionNode[]): MathKind {
  if (receiver === 'float') return 'float'
  return operands.some((o) => o.kind === 'float') ? 'float' : 'integer'
}

export function floatFromLiteral(core: SandstoneCore, value: number): Float {
  return new _RawFloatHandle(new LiteralNode(core, value, 'float'))
}

export function integerFromLiteral(core: SandstoneCore, value: number): Integer {
  return new _RawIntegerHandle(new LiteralNode(core, value, 'integer'))
}

export function loopIterator(
  core: SandstoneCore,
  kind: MathKind,
): { handle: Float | Integer, marker: LoopIteratorNode } {
  const marker = new LoopIteratorNode(core, kind)
  const handle = kind === 'integer'
    ? new _RawIntegerHandle(marker)
    : new _RawFloatHandle(marker)
  return { handle: handle as Float | Integer, marker }
}

export function floatFromNBT(core: SandstoneCore, nbt: NBTNumericOperand): Float {
  const literal = nbtOperandToLiteral(core, nbt)
  if (literal.kind === 'float') return new _RawFloatHandle(literal)
  return new _RawFloatHandle(new ConversionNode(core, literal, 'float'))
}

export function integerFromNBT(core: SandstoneCore, nbt: NBTNumericOperand): Integer {
  const literal = nbtOperandToLiteral(core, nbt)
  if (literal.kind === 'integer') return new _RawIntegerHandle(literal)
  return new _RawIntegerHandle(new ConversionNode(core, literal, 'integer'))
}

export function fromNBT(core: SandstoneCore, nbt: NBTNumericOperand): Float | Integer {
  const literal = nbtOperandToLiteral(core, nbt)
  return fromKind(core, literal, literal.kind)
}

export function floatFromFloat(core: SandstoneCore, source: Float): Float {
  void core
  return new _RawFloatHandle(new CopyNode(source.node.sandstoneCore, source.node))
}

export function integerFromFloat(core: SandstoneCore, source: Float): Integer {
  return new _RawIntegerHandle(new ConversionNode(core, source.node, 'integer'))
}

export function floatFromInteger(core: SandstoneCore, source: Integer): Float {
  return new _RawFloatHandle(new ConversionNode(core, source.node, 'float'))
}

export function integerFromInteger(core: SandstoneCore, source: Integer): Integer {
  void core
  return new _RawIntegerHandle(new CopyNode(source.node.sandstoneCore, source.node))
}

export function floatFromScore(core: SandstoneCore, score: Score): Float {
  // TODO: Does this actually work?
  return new _RawFloatHandle(new ScoreboardRefNode(core, score, 'float'))
}

export function integerFromScore(core: SandstoneCore, score: Score): Integer {
  return new _RawIntegerHandle(new ScoreboardRefNode(core, score))
}

export function floatFromDataPoint(core: SandstoneCore, dp: DataPointClass | DataPointPickClass): Float {
  return new _RawFloatHandle(new StorageRefNode(core, dp as DataPointClass, 'float'))
}

export function integerFromDataPoint(core: SandstoneCore, dp: DataPointClass | DataPointPickClass): Integer {
  return new _RawIntegerHandle(new StorageRefNode(core, dp as DataPointClass, 'integer'))
}

export function float(_core: SandstoneCore, node: MathExpressionNode): Float {
  return new _RawFloatHandle(node) as Float
}

export function integer(_core: SandstoneCore, node: MathExpressionNode): Integer {
  return new _RawIntegerHandle(node) as Integer
}

export function fromKind(
  core: SandstoneCore,
  node: MathExpressionNode,
  kind: MathKind,
): Float | Integer {
  return kind === 'float' ? float(core, node) : integer(core, node)
}

export const Float = _RawFloatHandle
export type Float = _RawFloatHandle & FloatBranded

export const Integer = _RawIntegerHandle
export type Integer = _RawIntegerHandle & IntegerBranded
