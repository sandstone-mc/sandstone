import type {
  JsonFloatRef,
} from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type {
  JsonIntRef,
} from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import type { JsonPredicateRef } from '../../../arguments/generated/_json/data/predicate.ts'
import type { MathKind } from '../ast/MathExpressionNode'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathConditionNode } from '../ast/MathConditionNode'
import {
  AndConditionNode,
  ComparisonConditionNode,
  NotConditionNode,
  OrConditionNode,
} from '../ast/nodes/conditions'
import type { ComparisonOp } from '../ast/nodes/conditions'
import { compileFloatOperand, compileIntOperand } from './mathProviderCompiler'
import { LiteralNode } from '../ast/nodes/leaves'

function comparisonKind(node: ComparisonConditionNode): MathKind {
  if (node.left.kind === 'float' || node.right.kind === 'float') return 'float'
  return 'integer'
}

interface RangeBounds {
  min?: number
  max?: number
}

/**
 * The float immediately below `value` (in MC's single precision).
 */
function floatBelow(value: number): number {
  const bits = new Int32Array(1)
  const floats = new Float32Array(bits.buffer)
  floats[0] = Math.fround(value)
  if (Number.isNaN(floats[0])) return value
  if (floats[0] === Infinity) return Math.fround(3.4028234663852886e38)
  if (floats[0] === 0) {
    // Zero is its own case: the bit patterns step from `+0`
    // (`0x00000000`) straight to NaN, but the next value in IEEE
    // order is the largest NEGATIVE denormal (`0x80000001`). `−0`
    // (`0x80000000`) compares equal to `+0`, so it is not the
    // neighbour. Without this, `x < 0` would also match `x == 0`.
    bits[0] = 0x80000001
    return floats[0]
  }
  // Decrement the magnitude: for negatives the bit pattern grows.
  bits[0] = floats[0] > 0 ? bits[0] - 1 : bits[0] + 1
  return floats[0]
}

/**
 * The float immediately above `value` (in MC's single precision).
 */
function floatAbove(value: number): number {
  const bits = new Int32Array(1)
  const floats = new Float32Array(bits.buffer)
  floats[0] = Math.fround(value)
  if (Number.isNaN(floats[0])) return value
  if (floats[0] === -Infinity) return Math.fround(-3.4028234663852886e38)
  if (floats[0] === 0) {
    // The mirror of `floatBelow`'s zero case; the next value above
    // zero is the smallest positive denormal (`0x00000001`), not
    // NaN.
    bits[0] = 1
    return floats[0]
  }
  bits[0] = floats[0] > 0 ? bits[0] + 1 : bits[0] - 1
  return floats[0]
}

/**
 * The range a comparison tests, given the operator and the value
 * being compared against.
 */
function boundsFor(
  op: ComparisonOp,
  against: number,
  kind: MathKind,
): RangeBounds {
  switch (op) {
    case '==': return { min: against, max: against }
    case '<=': return { max: against }
    case '>=': return { min: against }
    case '<': {
      if (kind === 'integer') return { max: against - 1 }
      return { max: floatBelow(against) }
    }
    case '>': {
      if (kind === 'integer') return { min: against + 1 }
      return { min: floatAbove(against) }
    }
    // `!=` is handled by the caller
    default: return {}
  }
}

function compileComparison(node: ComparisonConditionNode) {
  const kind = comparisonKind(node)

  if (node.op === '!=') {
    return {
      type: 'minecraft:inverted',
      term: compileTest(node, '==', kind),
    } as JsonPredicateRef
  }
  return compileTest(node, node.op, kind)
}

function compileTest(
  node: ComparisonConditionNode,
  op: ComparisonOp,
  kind: MathKind,
) {
  const { left, right } = node

  const rightIsConstant = LiteralNode.is(right)
  const leftIsConstant = LiteralNode.is(left)

  if (!leftIsConstant && !rightIsConstant) {
    return compileComputedTest(node, op, kind)
  }

  let valueNode = left
  let boundNode = right
  if (leftIsConstant && !rightIsConstant) {
    valueNode = right
    boundNode = left
  }

  const bound = LiteralNode.is(boundNode) ? boundNode.value : 0

  if (kind === 'integer') {
    const test = boundsFor(op, bound, 'integer')
    return {
      type: 'minecraft:int_value_check',
      value: compileIntOperand(valueNode),
      test: toIntRange(test),
    } as JsonPredicateRef
  }

  const test = boundsFor(op, bound, 'float')
  return {
    type: 'minecraft:float_value_check',
    value: compileFloatOperand(valueNode),
    test: toFloatRange(test),
  } as JsonPredicateRef
}

function compileComputedTest(
  node: ComparisonConditionNode,
  op: ComparisonOp,
  kind: MathKind,
): JsonPredicateRef {
  const { left, right } = node

  if (kind === 'integer') {
    const value = compileIntOperand(left)
    const bound = compileIntOperand(right)
    switch (op) {
      case '==':
        return intCheck(value, { min: bound, max: bound })
      case '<=':
        return intCheck(value, { max: bound })
      case '>=':
        return intCheck(value, { min: bound })
      case '<':
        return intCheck(value, { max: { type: 'sub', left: bound, right: 1 } })
      case '>':
        return intCheck(value, { min: { type: 'add', inputs: [bound, 1] } })
      default:
        break
    }
  }

  const value = compileFloatOperand(left)
  const bound = compileFloatOperand(right)
  switch (op) {
    case '==':
      return floatCheck(value, { min: bound, max: bound })
    case '<=':
      return floatCheck(value, { max: bound })
    case '>=':
      return floatCheck(value, { min: bound })
    case '<':
      return floatCheck(
        { type: 'floor', input: { type: 'sub', left: value, right: bound } },
        { max: -1 },
      )
    case '>':
      return floatCheck(
        { type: 'floor', input: { type: 'sub', left: bound, right: value } },
        { max: -1 },
      )
    default:
      break
  }

  throw new Error(
    `Math: cannot lower the comparison operator '${op}' into an MC predicate.`,
  )
}

function intCheck(
  value: JsonIntRef,
  test: { min?: JsonIntRef, max?: JsonIntRef },
): JsonPredicateRef {
  return {
    type: 'minecraft:int_value_check',
    value,
    test,
  } as JsonPredicateRef
}

function floatCheck(
  value: JsonFloatRef,
  test: { min?: JsonFloatRef, max?: JsonFloatRef },
): JsonPredicateRef {
  return {
    type: 'minecraft:float_value_check',
    value,
    test,
  } as JsonPredicateRef
}

function toIntRange(bounds: RangeBounds): { min?: number, max?: number } {
  const range: { min?: number, max?: number } = {}
  if (bounds.min !== undefined) range.min = bounds.min
  if (bounds.max !== undefined) range.max = bounds.max
  return range
}

function toFloatRange(bounds: RangeBounds): { min?: number, max?: number } {
  const range: { min?: number, max?: number } = {}
  if (bounds.min !== undefined) range.min = Math.fround(bounds.min)
  if (bounds.max !== undefined) range.max = Math.fround(bounds.max)
  return range
}

export function compileCondition(condition: MathConditionNode): JsonPredicateRef {
  if (ComparisonConditionNode.is(condition)) {
    return compileComparison(condition)
  }
  if (AndConditionNode.is(condition)) {
    return {
      type: 'minecraft:all_of',
      terms: condition.body.map((c) => compileCondition(c)),
    } as JsonPredicateRef
  }
  if (OrConditionNode.is(condition)) {
    return {
      type: 'minecraft:any_of',
      terms: condition.body.map((c) => compileCondition(c)),
    } as JsonPredicateRef
  }
  if (NotConditionNode.is(condition)) {
    return {
      type: 'minecraft:inverted',
      term: compileCondition(condition.condition),
    } as JsonPredicateRef
  }
  throw new Error(
    `Math: cannot lower the condition ${condition.constructor.name} into an MC `
    + 'predicate.',
  )
}

export function conditionKind(condition: MathConditionNode): MathKind {
  if (ComparisonConditionNode.is(condition)) return comparisonKind(condition)
  return 'float'
}
