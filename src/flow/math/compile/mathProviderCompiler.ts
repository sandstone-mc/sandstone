import type { DataPointClass } from '../../../variables/Data'
import { NBTFloat, NBTInt } from '../../../variables/nbt/NBTs'
import type { Score } from '../../../variables/Score'
import type { NamespacedString, NonEmptyString } from '../../../utils'
import type {
  JsonContextFloatProvider,
  JsonFloatRef,
} from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type {
  JsonContextIntProvider,
  JsonIntRef,
} from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import type { JsonScoreProvider } from '../../../arguments/generated/_json/data/util.ts'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import { StorageRefNode, LiteralNode, CopyNode, LoopIteratorNode, RandomNode, ScoreboardRefNode } from '../ast/nodes/leaves'
import { BinaryOpNode, AggregateNode, UnaryOpNode } from '../ast/nodes/operators'
import { ConversionNode } from '../ast/nodes/conversion'
import { ConditionalNode } from '../ast/nodes/conditional'
import { compileCondition } from './conditionCompiler'
import type { BinaryOp } from '../ast/nodes/operators'

const FLOAT_AGGREGATE_PROVIDER_OPS = [
  'mul', 'add', 'min', 'max', 'avg', 'length',
] as const

const INT_AGGREGATE_PROVIDER_OPS = [
  'mul', 'add', 'min', 'max', 'avg',
] as const

const FLOAT_BINARY_PROVIDER_OPS = [
  'div', 'mod', 'sub',
] as const

const INT_BINARY_PROVIDER_OPS = [
  'div', 'mod', 'sub', 'floor_div', 'floor_mod',
] as const

const FLOAT_SINGLE_PROVIDER_OPS = [
  'abs', 'ceil', 'cos', 'floor', 'negate',
  'round', 'sin', 'sqrt', 'truncate',
] as const

const INT_SINGLE_PROVIDER_OPS = [
  'abs', 'negate',
] as const

const INT_MIN = -2147483648
const INT_MAX = 2147483647

function isIn<T extends readonly string[]>(list: T, op: string): op is T[number] {
  return list.includes(op)
}

// TODO: Does this function need to exist?
function aggregateInputs<T>(refs: T[]): [T, ...T[]] {
  const [first, ...rest] = refs
  return [first, ...rest]
}

export type MathProviderJson = JsonContextFloatProvider | JsonContextIntProvider

// TODO: These should be merged
export function compileMathExpressionToProvider(node: MathExpressionNode): MathProviderJson {
  return node.kind === 'integer'
    ? compileIntProvider(node)
    : compileFloatProvider(node)
}

export function compileFloatProvider(node: MathExpressionNode): JsonContextFloatProvider {
  if (ConversionNode.is(node)) {
    return { type: 'from_int', input: compileIntProvider(node.source) }
  }
  if (ConditionalNode.is(node)) {
    return {
      type: 'conditional',
      condition: compileCondition(node.condition),
      on_true: compileFloatProvider(node.onTrue),
      on_false: compileFloatProvider(node.onFalse),
    }
  }
  if (StorageRefNode.is(node)) {
    return floatStorageProvider(node.dataPoint as DataPointClass<'storage'>)
  }
  if (LiteralNode.is(node)) {
    return new NBTFloat(node.value)
  }
  if (CopyNode.is(node)) {
    return compileFloatProvider(node.source)
  }
  if (ScoreboardRefNode.is(node)) {
    return { type: 'from_int', input: scoreProvider(node.score) }
  }
  if (RandomNode.is(node)) {
    const min: JsonFloatRef = node.min
      ? compileFloatOperand(node.min)
      : 1.1754944e-38
    // TODO: Is this the maximum safe value? Or does this end lose precision as well?
    const max: JsonFloatRef = node.max
      ? compileFloatOperand(node.max)
      : 3.4028235e+38
    return { type: 'uniform', min, max }
  }
  if (BinaryOpNode.is(node)) {
    const left = compileFloatOperand(node.operands[0])
    const right = compileFloatOperand(node.operands[1])
    return floatBinaryProvider(node.op, left, right)
  }
  if (AggregateNode.is(node)) {
    if (!isIn(FLOAT_AGGREGATE_PROVIDER_OPS, node.op)) {
      throwUnsupportedOp(node.op, 'aggregate', 'float')
    }
    const op = node.op
    const inputs = aggregateInputs(node.inputs.map((n) => compileFloatOperand(n)))
    return { type: op, inputs }
  }
  if (UnaryOpNode.is(node)) {
    if (!isIn(FLOAT_SINGLE_PROVIDER_OPS, node.op)) {
      throwUnsupportedOp(node.op, 'single', 'float')
    }
    const input = compileFloatOperand(node.operand)
    return { type: node.op, input }
  }
  if (LoopIteratorNode.is(node)) {
    throw new Error(
      'MathProviderCompiler: a loop\'s iterator has no value outside the '
        + 'loop. The loop\'s lowering (unrolling its body into the '
        + 'provider) is not implemented yet.',
    )
  }
  throw new Error(
    `MathProviderCompiler: unhandled math node ${node.constructor.name}. `
      + `In the future will be wrapped in MCFunction lowering.`,
  )
}

export type ChainStorageMap = Map<MathExpressionNode, DataPointClass<'storage'>>

export function compileWithChainReads(
  expression: MathExpressionNode,
  chainStorage: ChainStorageMap,
): MathProviderJson {
  return expression.kind === 'integer'
    ? compileIntWithChainReads(expression, chainStorage)
    : compileFloatWithChainReads(expression, chainStorage)
}

export function compileFloatWithChainReads(
  expression: MathExpressionNode,
  chainStorage: ChainStorageMap,
): JsonContextFloatProvider {
  const dp = chainStorage.get(expression)
  if (dp) return floatStorageProvider(dp)
  if (ConversionNode.is(expression)) {
    return {
      type: 'from_int',
      input: compileIntWithChainReads(expression.source, chainStorage),
    }
  }
  if (BinaryOpNode.is(expression)) {
    const left = compileFloatWithChainReads(expression.operands[0], chainStorage)
    const right = compileFloatOperand(expression.operands[1])
    return floatBinaryProvider(expression.op, left, right)
  }
  if (AggregateNode.is(expression)) {
    if (!isIn(FLOAT_AGGREGATE_PROVIDER_OPS, expression.op)) {
      throwUnsupportedOp(expression.op, 'aggregate', 'float')
    }
    const op = expression.op
    const inputs = aggregateInputs(expression.inputs.map((n, i) => (
      i === 0
        ? compileFloatWithChainReads(n, chainStorage)
        : compileFloatOperand(n)
    )))
    return { type: op, inputs }
  }
  if (UnaryOpNode.is(expression)) {
    if (!isIn(FLOAT_SINGLE_PROVIDER_OPS, expression.op)) {
      throwUnsupportedOp(expression.op, 'single', 'float')
    }
    const input = compileFloatOperand(expression.operand)
    return { type: expression.op, input }
  }
  return compileFloatProvider(expression)
}

export function compileIntWithChainReads(
  expression: MathExpressionNode,
  chainStorage: ChainStorageMap,
): JsonContextIntProvider {
  const dp = chainStorage.get(expression)
  if (dp) return intStorageProvider(dp)
  if (ConversionNode.is(expression)) {
    return {
      type: 'from_float',
      input: compileFloatWithChainReads(expression.source, chainStorage),
    }
  }
  if (BinaryOpNode.is(expression)) {
    const left = compileIntWithChainReads(expression.operands[0], chainStorage)
    const right = compileIntOperand(expression.operands[1])
    return intBinaryProvider(expression.op, left, right)
  }
  if (AggregateNode.is(expression)) {
    if (!isIn(INT_AGGREGATE_PROVIDER_OPS, expression.op)) {
      throwUnsupportedOp(expression.op, 'aggregate', 'integer')
    }
    const op = expression.op
    const inputs = aggregateInputs(expression.inputs.map((n, i) => (
      i === 0
        ? compileIntWithChainReads(n, chainStorage)
        : compileIntOperand(n)
    )))
    return { type: op, inputs }
  }
  if (UnaryOpNode.is(expression)) {
    if (!isIn(INT_SINGLE_PROVIDER_OPS, expression.op)) {
      throwUnsupportedOp(expression.op, 'single', 'integer')
    }
    const input = compileIntOperand(expression.operand)
    return { type: expression.op, input }
  }
  return compileIntProvider(expression)
}

function floatBinaryProvider(
  op: BinaryOp,
  left: JsonFloatRef,
  right: JsonFloatRef,
): JsonContextFloatProvider {
  if (isIn(FLOAT_BINARY_PROVIDER_OPS, op)) {
    return { type: op, left, right }
  }
  if (op === 'pow') {
    return { type: 'pow', base: left, exponent: right }
  }
  throwUnsupportedOp(op, 'binary', 'float')
}

function intBinaryProvider(
  op: BinaryOp,
  left: JsonIntRef,
  right: JsonIntRef,
): JsonContextIntProvider {
  if (isIn(INT_BINARY_PROVIDER_OPS, op)) {
    return { type: op, left, right }
  }
  if (op === 'pow') {
    return { type: 'pow', base: left, exponent: right }
  }
  throwUnsupportedOp(op, 'binary', 'integer')
}

export function compileFloatOperand(node: MathExpressionNode): JsonContextFloatProvider {
  if (node.kind === 'integer') {
    return { type: 'from_int', input: compileIntProvider(node) }
  }
  return compileFloatProvider(node)
}

export function compileIntProvider(node: MathExpressionNode): JsonContextIntProvider {
  if (ConversionNode.is(node)) {
    return { type: 'from_float', input: compileFloatProvider(node.source) }
  }
  if (ConditionalNode.is(node)) {
    return {
      type: 'conditional',
      condition: compileCondition(node.condition),
      on_true: compileIntProvider(node.onTrue),
      on_false: compileIntProvider(node.onFalse),
    }
  }
  if (StorageRefNode.is(node)) {
    return intStorageProvider(node.dataPoint as DataPointClass<'storage'>)
  }
  if (LiteralNode.is(node)) {
    return new NBTInt(node.value)
  }
  if (CopyNode.is(node)) {
    return compileIntProvider(node.source)
  }
  if (ScoreboardRefNode.is(node)) {
    return scoreProvider(node.score)
  }
  if (RandomNode.is(node)) {
    const min: JsonIntRef = node.min
      ? compileIntOperand(node.min)
      : INT_MIN
    const max: JsonIntRef = node.max
      ? compileIntOperand(node.max)
      : INT_MAX
    return { type: 'uniform', min, max }
  }
  if (BinaryOpNode.is(node)) {
    const left = compileIntOperand(node.operands[0])
    const right = compileIntOperand(node.operands[1])
    return intBinaryProvider(node.op, left, right)
  }
  if (AggregateNode.is(node)) {
    if (!isIn(INT_AGGREGATE_PROVIDER_OPS, node.op)) {
      throwUnsupportedOp(node.op, 'aggregate', 'integer')
    }
    const op = node.op
    const inputs = aggregateInputs(node.inputs.map((n) => compileIntOperand(n)))
    return { type: op, inputs }
  }
  if (UnaryOpNode.is(node)) {
    if (!isIn(INT_SINGLE_PROVIDER_OPS, node.op)) {
      throwUnsupportedOp(node.op, 'single', 'integer')
    }
    const input = compileIntOperand(node.operand)
    return { type: node.op, input }
  }
  if (LoopIteratorNode.is(node)) {
    throw new Error(
      'MathProviderCompiler: a loop\'s iterator has no value outside the '
        + 'loop. The loop\'s lowering (unrolling its body into the '
        + 'provider) is not implemented yet.',
    )
  }
  throw new Error(
    `MathProviderCompiler: unhandled math node ${node.constructor.name}. `
      + `In the future will be wrapped in MCFunction lowering.`,
  )
}

export function compileIntOperand(node: MathExpressionNode): JsonContextIntProvider {
  if (node.kind === 'float') {
    return { type: 'from_float', input: compileFloatProvider(node) }
  }
  return compileIntProvider(node)
}

function throwUnsupportedOp(
  op: string,
  kind: 'binary' | 'aggregate' | 'single',
  family: 'float' | 'integer',
): never {
  if (family === 'integer') {
    throw new Error(
      `MathProviderCompiler: ${kind} '${op}' has no minecraft context-int provider.`
    )
  }
  throw new Error(
    `MathProviderCompiler: ${kind} '${op}' has no minecraft context-float provider.`,
  )
}

function storagePath(dp: DataPointClass<'storage'>): NonEmptyString {
  const subPathRaw = Array.isArray(dp.path) ? dp.path.join('.') : String(dp.path ?? '')
  return (subPathRaw.length === 0 ? '.' : subPathRaw) as NonEmptyString
}

// TODO: Merge these
function floatStorageProvider(dp: DataPointClass<'storage'>): JsonContextFloatProvider {
  return {
    type: 'storage',
    storage: dp.currentTarget as NamespacedString,
    path: storagePath(dp),
  }
}

function intStorageProvider(dp: DataPointClass<'storage'>): JsonContextIntProvider {
  return {
    type: 'storage',
    storage: dp.currentTarget as NamespacedString,
    path: storagePath(dp),
  }
}

/** Loot-context entity tokens a `score` provider is allowed to read (besides `@s` → `this`). */
const CONTEXT_ENTITY_TOKENS = new Set<string>([
  'this',
  'killer',
  'attacker',
  'direct_killer',
  'direct_attacker',
  'killer_player',
  'attacking_player',
  'target_entity',
  'interacting_entity',
])

/**
 * The `target` of a `score` number provider. MC can only read the executing context entity or a
 * fixed player name/UUID here — arbitrary selectors are not representable. So `@s` (and the loot
 * context tokens) must be encoded as the `context` target: `{type:'fixed', name:'@s'}` would be
 * read as a literal entity named "@s" and evaluate to 0.
 */
function scoreProviderTarget(score: Score): JsonScoreProvider {
  const target = String(score.target)
  if (target === '@s') return { type: 'context', target: 'this' }
  if (CONTEXT_ENTITY_TOKENS.has(target)) return { type: 'context', target } as JsonScoreProvider
  return { type: 'fixed', name: target as NonEmptyString }
}

function scoreProvider(score: Score): JsonContextIntProvider {
  return {
    type: 'score',
    target: scoreProviderTarget(score),
    score: score.objective.name as NonEmptyString,
  }
}
