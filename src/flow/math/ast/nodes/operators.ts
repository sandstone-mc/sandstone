import type { SandstoneCore } from '../../../../core/sandstoneCore'
import * as util from 'util'
import { formatMath, getIndent, MATH_NODE_DEFAULT_DEPTH } from '../inspectHelpers'
import type { MathKind } from '../MathExpressionNode'
import { MathExpressionNode } from '../MathExpressionNode'
import type { MathNode } from '../MathNode'

export type BinaryOp =
  | 'add'
  | 'sub'
  | 'mul'
  | 'div'
  | 'mod'
  | 'floor_div'
  | 'floor_mod'
  | 'pow'
  | 'min'
  | 'max'

export type UnaryOp =
  | 'negate'
  | 'abs'
  | 'sqrt'
  | 'sin'
  | 'cos'
  | 'ceil'
  | 'floor'
  | 'round'
  | 'truncate'

export type AggregateOp = 'add' | 'mul' | 'min' | 'max' | 'avg' | 'length'

export class BinaryOpNode extends MathExpressionNode {
  static is(node: unknown): node is BinaryOpNode {
    return node instanceof BinaryOpNode
  }

  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    readonly op: BinaryOp,
    public operands: [MathExpressionNode, MathExpressionNode],
    kind?: MathKind,
  ) {
    super(sandstoneCore)
    this.kind = kind ?? operands[0].kind
    this.adoptChildren(this.operands)
  }

  override children(): MathNode[] {
    return this.operands
  }

  override rebuild(children: readonly MathNode[]): BinaryOpNode {
    return new BinaryOpNode(
      this.sandstoneCore,
      this.op,
      [children[0] as MathExpressionNode, children[1] as MathExpressionNode],
      this.kind,
    )
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.operands = [children[0] as MathExpressionNode, children[1] as MathExpressionNode]
    this.adoptChildren(this.operands)
    return this
  }

  /** @internal */
  getStructuralKey(): string {
    return `BinaryOp:${this.op}:${this.operands.map((o) => o.getStructuralKey()).join(':')}`
  }

  /** @internal */
  evaluateAsConstant(): number | undefined {
    const left = this.operands[0].evaluateAsConstant()
    if (left === undefined) return undefined
    const right = this.operands[1].evaluateAsConstant()
    if (right === undefined) return undefined
    return applyBinary(this.op, left, right, this.kind)
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(
      this.inspectClassName,
      `op=${JSON.stringify(this.op)}, kind=${JSON.stringify(this.kind)}`,
      this.operands,
      depth,
      getIndent(options),
      this,
    )
  }
}

function applyBinary(op: BinaryOp, a: number, b: number, kind: MathKind): number | undefined {
  const isInt = kind === 'integer'
  switch (op) {
    case 'add': return a + b
    case 'sub': return a - b
    case 'mul': return a * b
    case 'div': return b === 0 ? undefined : (isInt ? intDiv(a, b) : a / b)
    case 'mod': return b === 0 ? undefined : (isInt ? intMod(a, b) : a % b)
    case 'floor_div': return b === 0 ? undefined : (isInt ? intFloorDiv(a, b) : Math.floor(a / b))
    case 'floor_mod': return b === 0 ? undefined : (isInt ? intFloorMod(a, b) : a - Math.floor(a / b) * b)
    case 'pow': return Math.pow(a, b)
    case 'min': return Math.min(a, b)
    case 'max': return Math.max(a, b)
    default: return undefined
  }
}

function intDiv(a: number, b: number): number {
  const negative = (a < 0) !== (b < 0)
  const absA = Math.abs(a)
  const absB = Math.abs(b)
  let q = Math.floor(absA / absB)
  if (q * absB > absA) {
    q -= 1
  } else if ((q + 1) * absB <= absA) {
    q += 1
  }
  return negative ? -q : q
}

function intFloorDiv(a: number, b: number): number {
  let q = Math.floor(a / b)
  if (q * b > a) {
    q -= 1
  } else if ((q + 1) * b <= a) {
    q += 1
  }
  return q
}

function intMod(a: number, b: number): number {
  return a - intDiv(a, b) * b
}

function intFloorMod(a: number, b: number): number {
  return a - intFloorDiv(a, b) * b
}

export class AggregateNode extends MathExpressionNode {
  static is(node: unknown): node is AggregateNode {
    return node instanceof AggregateNode
  }

  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    readonly op: AggregateOp,
    public inputs: MathExpressionNode[],
    kind?: MathKind,
  ) {
    super(sandstoneCore)
    this.kind = kind ?? inputs[0].kind
    this.adoptChildren(this.inputs)
  }

  override children(): MathNode[] {
    return this.inputs
  }

  override rebuild(children: readonly MathNode[]): AggregateNode {
    return new AggregateNode(
      this.sandstoneCore,
      this.op,
      children as MathExpressionNode[],
      this.kind,
    )
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.inputs = children as MathExpressionNode[]
    this.adoptChildren(this.inputs)
    return this
  }

  /** @internal */
  getStructuralKey(): string {
    return `Aggregate:${this.op}:${this.inputs.map((i) => i.getStructuralKey()).join(':')}`
  }

  /** @internal */
  evaluateAsConstant(): number | undefined {
    const values = this.inputs.map((i) => i.evaluateAsConstant())
    if (values.some((v) => v === undefined)) return undefined
    const nums = values as number[]
    switch (this.op) {
      case 'add': return nums.reduce((a, b) => a + b, 0)
      case 'mul': return nums.reduce((a, b) => a * b, 1)
      case 'avg': {
        const sum = nums.reduce((a, b) => a + b, 0)
        if (this.kind === 'integer') return intDiv(sum, nums.length)
        return sum / nums.length
      }
      case 'min': return Math.min(...nums)
      case 'max': return Math.max(...nums)
      case 'length': return nums.length
      default: return undefined
    }
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(
      this.inspectClassName,
      `op=${JSON.stringify(this.op)}, count=${this.inputs.length}`,
      this.inputs,
      depth,
      getIndent(options),
      this,
    )
  }
}

export class UnaryOpNode extends MathExpressionNode {
  static is(node: unknown): node is UnaryOpNode {
    return node instanceof UnaryOpNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly op: UnaryOp,
    public operand: MathExpressionNode,
  ) {
    super(sandstoneCore)
    this.adoptChildren([operand])
  }

  override children(): MathNode[] {
    return [this.operand]
  }

  override rebuild(children: readonly MathNode[]): UnaryOpNode {
    return new UnaryOpNode(this.sandstoneCore, this.op, children[0] as MathExpressionNode)
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.operand = children[0] as MathExpressionNode
    this.adoptChildren([this.operand])
    return this
  }

  get kind(): MathKind {
    return this.operand.kind
  }

  /** @internal */
  getStructuralKey(): string {
    return `UnaryOp:${this.op}:${this.operand.getStructuralKey()}`
  }

  /** @internal */
  evaluateAsConstant(): number | undefined {
    const v = this.operand.evaluateAsConstant()
    if (v === undefined) return undefined
    switch (this.op) {
      case 'negate': return -v
      case 'abs': return Math.abs(v)
      case 'sqrt': return v < 0 ? undefined : Math.sqrt(v)
      case 'ceil': return Math.ceil(v)
      case 'floor': return Math.floor(v)
      case 'round': return Math.round(v)
      case 'truncate': return Math.trunc(v)
      case 'sin': return Math.sin(v)
      case 'cos': return Math.cos(v)
      default: return undefined
    }
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(
      this.inspectClassName,
      `op=${JSON.stringify(this.op)}`,
      [this.operand],
      depth,
      getIndent(options),
      this,
    )
  }
}
