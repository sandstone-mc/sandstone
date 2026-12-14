import type { SandstoneCore } from '../../core/sandstoneCore'
import { DataPointClass } from 'sandstone/variables/Data'
import { DataPointPickClass } from 'sandstone/core/Macro'
import { Score } from 'sandstone/variables/Score'
import {
  EnchantmentLevelNode,
  EnvironmentAttributeNode,
  isNBTNumericOperand,
  nbtOperandKind,
  nbtOperandToLiteral,
  PickNode,
  RandomNode,
} from './ast/nodes/leaves'
import type { NBTNumericOperand } from './ast/nodes/leaves'
import {
  AggregateNode,
  BinaryOpNode,
  UnaryOpNode,
  type AggregateOp,
  type BinaryOp,
  type UnaryOp,
} from './ast/nodes/operators'
import { ConditionalNode } from './ast/nodes/conditional'
import { Float, Integer } from './ast/handles'
import * as handle from './ast/handles'
import type { FloatOperand } from './ast/handles'
import type { MathExpressionNode, MathKind } from './ast/MathExpressionNode'
import { MathConditionNode } from './ast/MathConditionNode'
import {
  andOf,
  notOf,
  orOf,
} from './ast/nodes/conditions'
import {
  MathLoopNode,
  MathReturnNode,
} from './ast/nodes/control'
import type { MathCaseValue } from './ast/nodes/control'
import { MathFunctionNode, type MathFunctionOutputs } from './ast/MathFunctionNode'
import * as polyfill from './polyfills'
import { MathIfStatement, MathIfReturnOnlyStatement } from './ast/MathIfStatement'
import { snapshotMathValue } from './ast/nodes/control'
import {
  MathSwitchStatement,
  executeMathSwitchTuple,
  type MathSwitchCaseTuple,
} from './ast/MathSwitchStatement'
import type { MCFunctionClass } from 'sandstone'

export { Float, Integer }

export function mathFunction<R>(
  sandstoneCore: SandstoneCore,
  outputs: R,
  callback: () => void,
): MathFunctionNode {
  let schema: MathFunctionOutputs
  if (outputs === Float) {
    schema = { kind: 'scalar', value: 'float' }
  } else if (outputs === Integer) {
    schema = { kind: 'scalar', value: 'integer' }
  } else {
    const fields: Record<string, 'float' | 'integer'> = {}
    for (const [k, v] of Object.entries(outputs as Record<string, typeof Float | typeof Integer>)) {
      fields[k] = v === Float ? 'float' : 'integer'
    }
    schema = { kind: 'record', fields }
  }

  const fn = new MathFunctionNode(sandstoneCore, undefined, schema)
  try {
    callback()
  } finally {
    fn.dispose()
  }
  return fn
}

export type MathOutputsSchema =
  | typeof Float
  | typeof Integer
  | { readonly [K: string]: typeof Float | typeof Integer }


// TODO: Determine what the point of this is
export type MathSchemaValue<R> =
  R extends Float | typeof Float ? Float :
  R extends Integer | typeof Integer ? Integer :
  R extends Record<string, typeof Float | typeof Integer | Float | Integer>
    ? { [K in keyof R]: R[K] extends typeof Float | Float ? Float : R[K] extends typeof Integer | Integer ? Integer : never }
    : never

export type _Math<R = MathOutputsSchema> = SandstoneMath<R>

const DEGREES_PER_RADIAN = Math.fround(180 / Math.PI)

const RADIANS_PER_DEGREE = Math.fround(Math.PI / 180)

export class SandstoneMath<R = MathOutputsSchema> {
  constructor(
    public sandstoneCore: SandstoneCore,
    /**
     * When true, `sine`/`cosine` use MC's raw `sin`/`cos` number providers (a
     * 65536-entry lookup table, accurate to ~`1e-4`) instead of the
     * discarded-angle-corrected lookup that is the default. Set by
     * `MathOptions.useVanillaTrig`.
     */
    private readonly useVanillaTrig = false,
  ) {}

  float(init: number | Float | Integer | Score | DataPointClass | DataPointPickClass | NBTNumericOperand = 0): Float {
    if (typeof init === 'number') return handle.floatFromLiteral(this.sandstoneCore, init)
    if (isNBTNumericOperand(init)) return handle.floatFromNBT(this.sandstoneCore, init)
    if (init instanceof Score) return handle.floatFromScore(this.sandstoneCore, init)
    if (init instanceof DataPointClass || (init as { constructor?: { name?: string } }).constructor?.name === 'DataPointPickClass') {
      return handle.floatFromDataPoint(this.sandstoneCore, init as DataPointClass | DataPointPickClass)
    }
    if ((init as Float | Integer).kind === 'integer') {
      return handle.floatFromInteger(this.sandstoneCore, init as Integer)
    }
    return handle.floatFromFloat(this.sandstoneCore, init as Float)
  }

  integer(init: number | Integer | Float | Score | DataPointClass | DataPointPickClass | NBTNumericOperand = 0): Integer {
    if (typeof init === 'number') return handle.integerFromLiteral(this.sandstoneCore, init)
    if (isNBTNumericOperand(init)) return handle.integerFromNBT(this.sandstoneCore, init)
    if (init instanceof Score) return handle.integerFromScore(this.sandstoneCore, init)
    if (init instanceof DataPointClass || init instanceof DataPointPickClass) {
      return handle.integerFromDataPoint(this.sandstoneCore, init)
    }
    if (init.kind === 'float') return handle.integerFromFloat(this.sandstoneCore, init)
    return handle.integerFromInteger(this.sandstoneCore, init)
  }

  sum(values: Float[]): Float
  sum(...values: Float[]): Float
  sum(values: Integer[]): Integer
  sum(...values: Integer[]): Integer
  sum(values: (Float | Integer | number | NBTNumericOperand)[]): Float
  sum(...values: (Float | Integer | number | NBTNumericOperand)[]): Float
  sum(values: (Float | Integer | number | NBTNumericOperand)[], result: 'float'): Float
  sum(values: (Float | Integer | number | NBTNumericOperand)[], result: 'integer'): Integer
  sum(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand | 'float' | 'integer')[]): any {
    return aggregate(this.sandstoneCore, 'add', args, 'float', 'add')
  }

  product(values: Float[]): Float
  product(...values: Float[]): Float
  product(values: Integer[]): Integer
  product(...values: Integer[]): Integer
  product(values: (Float | Integer | number | NBTNumericOperand)[]): Float
  product(...values: (Float | Integer | number | NBTNumericOperand)[]): Float
  product(values: (Float | Integer | number | NBTNumericOperand)[], result: 'float'): Float
  product(values: (Float | Integer | number | NBTNumericOperand)[], result: 'integer'): Integer
  product(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand | 'float' | 'integer')[]): any {
    return aggregate(this.sandstoneCore, 'mul', args, 'float', 'mul')
  }

  average(values: Float[]): Float
  average(...values: Float[]): Float
  average(values: Integer[]): Integer
  average(...values: Integer[]): Integer
  average(values: (Float | Integer | number | NBTNumericOperand)[]): Float
  average(...values: (Float | Integer | number | NBTNumericOperand)[]): Float
  average(values: (Float | Integer | number | NBTNumericOperand)[], result: 'float'): Float
  average(values: (Float | Integer | number | NBTNumericOperand)[], result: 'integer'): Integer
  average(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand | 'float' | 'integer')[]): any {
    return aggregate(this.sandstoneCore, 'avg', args, 'float', 'avg')
  }

  max(values: Float[]): Float
  max(...values: Float[]): Float
  max(values: Integer[]): Integer
  max(...values: Integer[]): Integer
  max(values: (Float | Integer | number | NBTNumericOperand)[]): Float
  max(...values: (Float | Integer | number | NBTNumericOperand)[]): Float
  max(values: (Float | Integer | number | NBTNumericOperand)[], result: 'float'): Float
  max(values: (Float | Integer | number | NBTNumericOperand)[], result: 'integer'): Integer
  max(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand | 'float' | 'integer')[]): any {
    return aggregate(this.sandstoneCore, 'max', args, 'float', 'max')
  }

  min(values: Float[]): Float
  min(...values: Float[]): Float
  min(values: Integer[]): Integer
  min(...values: Integer[]): Integer
  min(values: (Float | Integer | number | NBTNumericOperand)[]): Float
  min(...values: (Float | Integer | number | NBTNumericOperand)[]): Float
  min(values: (Float | Integer | number | NBTNumericOperand)[], result: 'float'): Float
  min(values: (Float | Integer | number | NBTNumericOperand)[], result: 'integer'): Integer
  min(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand | 'float' | 'integer')[]): any {
    return aggregate(this.sandstoneCore, 'min', args, 'float', 'min')
  }

  subtract(a: Float, b: Float | Integer | number | NBTNumericOperand): Float
  subtract(a: Integer, b: number): Float
  subtract(a: Integer, b: Float | Integer | NBTNumericOperand): Integer
  subtract(a: Float | Integer, b: Float | Integer | number | NBTNumericOperand): any {
    const op: BinaryOp = 'sub'
    if (a.kind === 'integer' && operandKindOf(b) === 'integer') {
      return binaryOp(this.sandstoneCore, op, a, b, 'integer')
    }
    return binaryOp(this.sandstoneCore, op, a, b, 'float')
  }

  add(values: Float[]): Float
  add(...values: Float[]): Float
  add(values: Integer[]): Integer
  add(...values: Integer[]): Integer
  add(values: (Float | Integer | number | NBTNumericOperand)[]): Float
  add(...values: (Float | Integer | number | NBTNumericOperand)[]): Float
  add(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand)[]): Float | Integer {
    return aggregate(this.sandstoneCore, 'add', args, 'float', 'add')
  }

  multiply(values: Float[]): Float
  multiply(...values: Float[]): Float
  multiply(values: Integer[]): Integer
  multiply(...values: Integer[]): Integer
  multiply(values: (Float | Integer | number | NBTNumericOperand)[]): Float
  multiply(...values: (Float | Integer | number | NBTNumericOperand)[]): Float
  multiply(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand)[]): Float | Integer {
    return aggregate(this.sandstoneCore, 'mul', args, 'float', 'mul')
  }

  divide(a: Float, b: Float | Integer | number | NBTNumericOperand): Float
  divide(a: Integer, b: number, floored?: boolean): Float
  divide(a: Integer, b: Float | Integer | NBTNumericOperand, floored?: boolean): Integer
  divide(a: Float | Integer, b: Float | Integer | number | NBTNumericOperand, floored = true): any {
    const bothInt = a.kind === 'integer' && operandKindOf(b) === 'integer'
    const op: BinaryOp = bothInt && floored ? 'floor_div' : 'div'
    return binaryOp(this.sandstoneCore, op, a, b, bothInt ? 'integer' : 'float')
  }

  modulo(a: Float, b: Float | Integer | number | NBTNumericOperand): Float
  modulo(a: Integer, b: number, floored?: boolean): Float
  modulo(a: Integer, b: Float | Integer | NBTNumericOperand, floored?: boolean): Integer
  modulo(a: Float | Integer, b: Float | Integer | number | NBTNumericOperand, floored = true): any {
    const bothInt = a.kind === 'integer' && operandKindOf(b) === 'integer'
    const op: BinaryOp = bothInt && floored ? 'floor_mod' : 'mod'
    return binaryOp(this.sandstoneCore, op, a, b, bothInt ? 'integer' : 'float')
  }

  abs(value: Float): Float
  abs(value: Integer): Integer
  abs(value: Float | Integer | NBTNumericOperand): any {
    const v = this.unaryOperand(value)
    return unaryOp(this.sandstoneCore, 'abs', v, v.kind)
  }

  exponentiate(a: Float, b: Float | Integer | number | NBTNumericOperand): Float
  exponentiate(a: Integer, b: Float | Integer | number | NBTNumericOperand): Integer
  exponentiate(a: Float | Integer, b: Float | Integer | number | NBTNumericOperand): any {
    const op: BinaryOp = 'pow'
    const bKind = operandKindOf(b)
    return binaryOp(this.sandstoneCore, op, a, b, a.kind === 'float' || bKind === 'float' ? 'float' : 'integer')
  }

  sqrt(value: Float | NBTNumericOperand): Float {
    return unaryOp(this.sandstoneCore, 'sqrt', this.unaryOperand(value), 'float')
  }

  /**
   * MC has no Natural Logarithm provider, so this is a polyfill: the algorithm is
   * inlined into the expression tree as ordinary arithmetic and lowers
   * to one nested provider. See `polyfills/ln.ts` for the derivation.
   */
  ln(value: Float | NBTNumericOperand): Float {
    return polyfill.buildLn(this as SandstoneMath, this.unaryOperand(value) as Float)
  }

  /**
   * @param base Defaults to 10.
   * 
   * MC has no Logarithm provider, so this is a polyfill: the algorithm is
   * inlined into the expression tree as ordinary arithmetic and lowers
   * to one nested provider. See `polyfills/log.ts` for the derivation.
   */
  log(value: Float | NBTNumericOperand, base: number | Float | NBTNumericOperand = 10): Float {
    const operand = this.unaryOperand(value) as Float
    const staticBase = polyfill.staticBaseValue(base)
    if (staticBase !== undefined) {
      if (staticBase <= 0 || staticBase === 1) {
        throw new Error(`Math.log: the base must be positive and not 1 (got ${staticBase}).`)
      }
      if (staticBase === 2) {
        return polyfill.buildLog2(this as SandstoneMath, operand)
      }
      if (staticBase === 10) {
        polyfill.buildLog10(this as SandstoneMath, operand)
      }
    }
    return polyfill.buildLog(this as SandstoneMath, operand, this.baseHandle(base))
  }

  private baseHandle(base: number | Float | NBTNumericOperand): Float {
    if (typeof base === 'number') return this.float(base)
    if (isNBTNumericOperand(base)) return this.float(base)
    if (!(base instanceof Float)) {
      throw new Error(
        'Math.log: the base must be a number, an NBT primitive, or a float '
        + `handle. Got ${(base as any)?.constructor?.name ?? typeof base}.`,
      )
    }
    return base
  }

  vectorLength(components: Float[]): Float
  vectorLength(...components: Float[]): Float
  vectorLength(components: (Float | Integer | number | NBTNumericOperand)[]): Float
  vectorLength(...components: (Float | Integer | number | NBTNumericOperand)[]): Float
  vectorLength(...args: ((Float | Integer | number | NBTNumericOperand)[] | Float | Integer | number | NBTNumericOperand)[]): any {
    return aggregate(this.sandstoneCore, 'length', args as never, 'float', 'length')
  }

  ceil(value: Float | NBTNumericOperand): Float { return unaryOp(this.sandstoneCore, 'ceil', this.unaryOperand(value), 'float') }
  truncate(value: Float | NBTNumericOperand): Float { return unaryOp(this.sandstoneCore, 'truncate', this.unaryOperand(value), 'float') }
  round(value: Float | NBTNumericOperand): Float { return unaryOp(this.sandstoneCore, 'round', this.unaryOperand(value), 'float') }
  floor(value: Float | NBTNumericOperand): Float { return unaryOp(this.sandstoneCore, 'floor', this.unaryOperand(value), 'float') }

  /**
   * `sin(angle)`, `angle` in radians.
   *
   * By default this corrects MC's built-in `sin` lookup with the discarded
   * angle, reaching the float32 floor (~`5e-7`). Pass `{ useVanillaTrig: true }`
   * to `_.Math(...)` for the raw table lookup (accurate to ~`1e-4`) instead.
   */
  sine(angle: Float | NBTNumericOperand): Float {
    if (this.useVanillaTrig) {
      return unaryOp(this.sandstoneCore, 'sin', this.unaryOperand(angle), 'float')
    }
    return polyfill.buildSine(this as SandstoneMath, this.floatOperand(angle), rawTrig(this.sandstoneCore))
  }

  /**
   * `cos(angle)`, `angle` in radians.
   *
   * By default this corrects MC's built-in `cos` lookup with the discarded
   * angle, reaching the float32 floor (~`5e-7`). Pass `{ useVanillaTrig: true }`
   * to `_.Math(...)` for the raw table lookup (accurate to ~`1e-4`) instead.
   */
  cosine(angle: Float | NBTNumericOperand): Float {
    if (this.useVanillaTrig) {
      return unaryOp(this.sandstoneCore, 'cos', this.unaryOperand(angle), 'float')
    }
    return polyfill.buildCosine(this as SandstoneMath, this.floatOperand(angle), rawTrig(this.sandstoneCore))
  }

  /**
   * MC has no hyperbolic trig functions, so this is a polyfill: the algorithm is
   * inlined into the expression tree as ordinary arithmetic and lowers
   * to one nested provider. See `polyfills/tanh.ts` for the derivation.
   */
  tanh(value: Float | NBTNumericOperand): Float {
    return polyfill.buildTanh(this as SandstoneMath, this.floatOperand(value))
  }

  /**
   * MC has no arc trig functions, so this is a polyfill: the algorithm is
   * inlined into the expression tree as ordinary arithmetic and lowers
   * to one nested provider. See `polyfills/arc.ts` for the derivation.
   */
  arcSine(ratio: Float | NBTNumericOperand): Float {
    return polyfill.buildArcSine(this as SandstoneMath, this.floatOperand(ratio))
  }

  /**
   * MC has no arc trig functions, so this is a polyfill: the algorithm is
   * inlined into the expression tree as ordinary arithmetic and lowers
   * to one nested provider. See `polyfills/arc.ts` for the derivation.
   */
  arcCosine(ratio: Float | NBTNumericOperand): Float {
    return polyfill.buildArcCosine(this as SandstoneMath, this.floatOperand(ratio))
  }

  /**
   * MC has no arc trig functions, so this is a polyfill: the algorithm is
   * inlined into the expression tree as ordinary arithmetic and lowers
   * to one nested provider. See `polyfills/arc.ts` for the derivation.
   */
  arcTangent(ratio: Float | NBTNumericOperand): Float {
    return polyfill.buildAtan(this as SandstoneMath, this.floatOperand(ratio))
  }

  /**
   * Angle of the point `(x, y)` in radians.
   */
  atan2(y: Float | NBTNumericOperand, x: Float | NBTNumericOperand): Float {
    return polyfill.buildAtan2(
      this as SandstoneMath,
      this.floatOperand(y),
      this.floatOperand(x),
    )
  }

  toDegrees(radians: Float | NBTNumericOperand): Float {
    return this.multiply([this.unaryOperand(radians), this.float(DEGREES_PER_RADIAN)])
  }

  toRadians(degrees: Float | NBTNumericOperand): Float {
    return this.multiply([this.unaryOperand(degrees), this.float(RADIANS_PER_DEGREE)])
  }

  /**
   * `-1`, `0` or `+1`, by the sign of the value.
   */
  sign(value: Float): Float
  sign(value: Integer): Integer
  sign(value: NBTNumericOperand): Float | Integer
  sign(value: Float | Integer | NBTNumericOperand): Float | Integer {
    const operand = this.unaryOperand(value)

    if (operand.kind === 'integer') {
      const zero = this.integer(0)
      return this.conditional(
        operand['>'](zero),
        this.integer(1),
        this.conditional(operand['<'](zero), this.integer(-1), zero),
      )
    }

    const zero = this.float(0)
    return this.conditional(
      operand['>'](zero),
      this.float(1),
      this.conditional(operand['<'](zero), this.float(-1), zero),
    )
  }

  conditional(condition: MathConditionNode, onTrue: Float, onFalse: Float): Float
  conditional(condition: MathConditionNode, onTrue: Integer, onFalse: Integer): Integer
  conditional(condition: MathConditionNode, onTrue: Float | Integer, onFalse: Float | Integer): Float
  conditional(condition: MathConditionNode, onTrue: Float | Integer, onFalse: Float | Integer): Float | Integer {
    const kind: MathKind = onTrue.kind === 'float' || onFalse.kind === 'float' ? 'float' : 'integer'
    const node = new ConditionalNode(this.sandstoneCore, condition, onTrue.node, onFalse.node, kind)
    return handle.fromKind(this.sandstoneCore, node, kind)
  }

  random(range?: { min?: Float | Integer | NBTNumericOperand; max?: Float | Integer | NBTNumericOperand }, result?: 'float'): Float
  random(range: { min?: Float | Integer | NBTNumericOperand; max?: Float | Integer | NBTNumericOperand }, result: 'integer'): Integer
  random(
    range: { min?: Float | Integer | NBTNumericOperand; max?: Float | Integer | NBTNumericOperand } = {},
    result: 'float' | 'integer' = 'float',
  ): Float | Integer {
    const minNode = range.min ? operandNode(this.sandstoneCore, range.min) : undefined
    const maxNode = range.max ? operandNode(this.sandstoneCore, range.max) : undefined
    const node = new RandomNode(this.sandstoneCore, minNode, maxNode, result)
    return handle.fromKind(this.sandstoneCore, node, node.kind)
  }

  /** Weighted random pick from values */
  pick(values: { value: Integer; weight: number | Float | NBTNumericOperand }[]): Integer
  pick(values: { value: Float; weight: number | Float | NBTNumericOperand }[]): Float
  pick(values: { value: Float | Integer | NBTNumericOperand; weight: number | Float | NBTNumericOperand }[]) {
    const entries = values.map((entry) => {
      const value = operandNode(this.sandstoneCore, entry.value)
      const weight = typeof entry.weight === 'number'
        ? entry.weight
        : operandNode(this.sandstoneCore, entry.weight)
      return { value, weight }
    })
    const node = new PickNode(this.sandstoneCore, entries)
    return handle.fromKind(this.sandstoneCore, node, node.kind)
  }

  enchantmentLevel(): Float {
    return handle.float(this.sandstoneCore, new EnchantmentLevelNode(this.sandstoneCore))
  }

  environmentAttribute(): Float {
    return handle.float(this.sandstoneCore, new EnvironmentAttributeNode(this.sandstoneCore))
  }

  if(condition: MathConditionNode): MathIfReturnOnlyStatement
  if(condition: MathConditionNode, callback: () => void): MathIfStatement
  if(condition: MathConditionNode, callback?: () => void): any {
    if (callback) {
      return new MathIfStatement(this.sandstoneCore, condition, callback)
    }
    return new MathIfReturnOnlyStatement(this.sandstoneCore, condition)
  }

  and(...conditions: MathConditionNode[]): MathConditionNode
  and(conditions: MathConditionNode[]): MathConditionNode
  and(...args: MathConditionNode[] | [MathConditionNode[]]): MathConditionNode {
    const list = (args.length === 1 && Array.isArray(args[0]) ? args[0] : args) as MathConditionNode[]
    return andOf(this.sandstoneCore, list)
  }

  or(...conditions: MathConditionNode[]): MathConditionNode
  or(conditions: MathConditionNode[]): MathConditionNode
  or(...args: MathConditionNode[] | [MathConditionNode[]]): MathConditionNode {
    const list = (args.length === 1 && Array.isArray(args[0]) ? args[0] : args) as MathConditionNode[]
    return orOf(this.sandstoneCore, list)
  }

  not(condition: MathConditionNode): MathConditionNode {
    return notOf(this.sandstoneCore, condition)
  }

  return(value: MathSchemaValue<R>) {
    const snap = snapshotMathValue(value) as Float | Integer | Record<string, Float | Integer>
    const ret = new MathReturnNode(this.sandstoneCore, snap)
    const stack = this.sandstoneCore.mathStack
    if (stack.some((frame) => MathLoopNode.is(frame))) {
      throw new Error(
        '_.Math.return: a return inside a loop is not supported. Use the loop\'s condition to end the loop instead.',
      )
    }
    const top = stack[stack.length - 1] as { append?: (n: MathReturnNode) => void } | undefined
    if (top && typeof top.append === 'function') {
      top.append(ret)
      return
    }
    throw new Error('_.Math.return: must be called inside an `_.if`/`_.switch` body.')
  }

  while(condition: MathConditionNode, callback: () => void): MathLoopNode {
    return new MathLoopNode(this.sandstoneCore, { condition }, callback)
  }

  for(
    initial: number | Float | Integer | NBTNumericOperand,
    end: (iterator: Float | Integer) => MathConditionNode,
    iterate: (iterator: Float | Integer) => Float | Integer,
    callback: (iterator: Float | Integer) => unknown,
  ): MathLoopNode
  for(
    range: [start: number | Float | Integer | NBTNumericOperand, end: number | Float | Integer | NBTNumericOperand],
    type: 'iterate',
    callback: (iterator: Float | Integer) => unknown,
  ): MathLoopNode
  for(
    arg1: number | Float | Integer | NBTNumericOperand | [start: number | Float | Integer | NBTNumericOperand, end: number | Float | Integer | NBTNumericOperand],
    arg2: ((iterator: Float | Integer) => MathConditionNode) | 'iterate',
    arg3: ((iterator: Float | Integer) => Float | Integer) | ((iterator: Float | Integer) => unknown),
    arg4?: (iterator: Float | Integer) => unknown,
  ): MathLoopNode {
    if (arg2 === 'iterate' && Array.isArray(arg1)) {
      // Range form: `_.for([start, end], 'iterate', cb)`.
      const range = arg1 as [number | Float | Integer | NBTNumericOperand, number | Float | Integer | NBTNumericOperand]
      const start = range[0]
      const end = range[1]
      const endHandle: Float | Integer = this.numericHandle(end)
      const cb = arg3 as (iterator: Float | Integer) => unknown
      const iterateFn = (it: Float | Integer): Float | Integer => it['+='](1)
      const { handle: stubIterator } = handle.loopIterator(this.sandstoneCore, this.numericKind(start))
      const condition = (stubIterator as Float)['<='](endHandle as Float)
      return new MathLoopNode(
        this.sandstoneCore,
        { condition, initial: start, iterate: iterateFn, iterator: stubIterator },
        () => cb(stubIterator),
      )
    }
    if (typeof arg2 === 'function') {
      // Explicit form: `_.for(initial, end, iterate, cb)`.
      const initial = arg1 as number | Float | Integer | NBTNumericOperand
      const cb = (arg4 ?? arg3) as (iterator: Float | Integer) => unknown
      const realIterate = arg3 as (iterator: Float | Integer) => Float | Integer
      const { handle: stubIterator } = handle.loopIterator(this.sandstoneCore, this.numericKind(initial))
      const condition = arg2(stubIterator)
      return new MathLoopNode(
        this.sandstoneCore,
        { condition, initial, iterate: realIterate, iterator: stubIterator },
        () => cb(stubIterator),
      )
    }
    throw new Error('_.Math.for: invalid arguments')
  }

  switch<ValueType extends Float | Integer>(
    value: ValueType,
    cases: MathSwitchCaseTuple[],
  ): MathSwitchStatement {
    const statement = executeMathSwitchTuple(this.sandstoneCore, value, cases)
    statement.finalize()
    return statement
  }

  case(value: MathCaseValue, callback: () => void) {
    return { __case: { value, callback } } as const
  }

  private numericHandle(value: number | Float | Integer | NBTNumericOperand): Float | Integer {
    if (typeof value === 'number') return this.float(value)
    if (isNBTNumericOperand(value)) return handle.fromNBT(this.sandstoneCore, value)
    return value
  }

  private numericKind(value: number | Float | Integer | NBTNumericOperand): MathKind {
    if (typeof value === 'number') return 'float'
    if (isNBTNumericOperand(value)) return nbtOperandKind(value)
    return value.kind
  }

  private unaryOperand(value: Float | Integer | NBTNumericOperand): Float | Integer {
    if (isNBTNumericOperand(value)) return handle.fromNBT(this.sandstoneCore, value)
    return value
  }

  private floatOperand(value: Float | Integer | NBTNumericOperand): Float {
    const operand = this.unaryOperand(value)
    return operand.kind === 'integer' ? this.float(operand) : operand
  }

  // TODO
  mcfunction(_fn: MCFunctionClass): Integer {
    throw new Error('_.Math.mcfunction: TODO')
  }
}

/** The raw `minecraft:sin` / `minecraft:cos` providers, for the corrected trig. */
const rawTrig = (core: SandstoneCore): polyfill.RawTrig => ({
  sine: (x) => unaryOp(core, 'sin', x, 'float'),
  cosine: (x) => unaryOp(core, 'cos', x, 'float'),
})

function aggregate(
  core: SandstoneCore,
  op: AggregateOp,
  args: unknown[],
  defaultKind: MathKind,
  _opName: string,
): Float | Integer {
  const flat: (Float | Integer | number | NBTNumericOperand)[] = []
  let explicitKind: MathKind | undefined
  for (const a of args) {
    if (a === 'float' || a === 'integer') {
      explicitKind = a
      continue
    }
    if (Array.isArray(a)) {
      for (const inner of a) {
        if (inner === 'float' || inner === 'integer') {
          explicitKind = inner
          continue
        }
        flat.push(inner as Float | Integer | number | NBTNumericOperand)
      }
      continue
    }
    flat.push(a as Float | Integer | number | NBTNumericOperand)
  }
  if (flat.length === 0) {
    throw new Error(`SandstoneMath.aggregate(${op}): no inputs provided.`)
  }
  const allInt = flat.every((v) => (typeof v === 'number' ? Number.isInteger(v) : operandKindOf(v) === 'integer'))
  const kind: MathKind = explicitKind ?? (allInt ? 'integer' : defaultKind)
  const inputs = flat.map((v) => handle.toExpr(core, v, kind))
  return handle.fromKind(core, new AggregateNode(core, op, inputs, kind), kind)
}

function operandKindOf(value: Float | Integer | number | NBTNumericOperand): MathKind | undefined {
  if (typeof value === 'number') return undefined
  if (isNBTNumericOperand(value)) return nbtOperandKind(value)
  return value.kind
}

function operandNode(
  core: SandstoneCore,
  value: Float | Integer | NBTNumericOperand,
): MathExpressionNode {
  if (isNBTNumericOperand(value)) return nbtOperandToLiteral(core, value)
  return value.node
}

function binaryOp<K extends MathKind>(
  core: SandstoneCore,
  op: BinaryOp,
  a: Float | Integer,
  b: FloatOperand,
  resultKind: K,
): K extends 'float' ? Float : Integer {
  return handle.fromKind(core, new BinaryOpNode(core, op, [a.node, handle.toExpr(core, b, resultKind)], resultKind), resultKind) as K extends 'float' ? Float : Integer
}

function unaryOp<K extends MathKind>(
  core: SandstoneCore,
  op: UnaryOp,
  value: Float | Integer,
  resultKind: K,
): K extends 'float' ? Float : Integer {
  return handle.fromKind(core, new UnaryOpNode(core, op, value.node), resultKind) as K extends 'float' ? Float : Integer
}
