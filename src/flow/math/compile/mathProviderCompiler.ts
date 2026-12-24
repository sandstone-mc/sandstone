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
import type { MathExpressionNode, MathKind } from '../ast/MathExpressionNode'
import type { MathConditionNode } from '../ast/MathConditionNode'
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

interface ProviderSpec {
  aggregateOps: readonly string[]
  binaryOps: readonly string[]
  singleOps: readonly string[]
  minDefault: number
  // TODO: Is this the maximum safe value? Or does this end lose precision as well?
  maxDefault: number
}

const PROVIDER_SPEC: Record<MathKind, ProviderSpec> = {
  float: {
    aggregateOps: FLOAT_AGGREGATE_PROVIDER_OPS,
    binaryOps: FLOAT_BINARY_PROVIDER_OPS,
    singleOps: FLOAT_SINGLE_PROVIDER_OPS,
    minDefault: 1.1754944e-38,
    maxDefault: 3.4028235e+38,
  },
  integer: {
    aggregateOps: INT_AGGREGATE_PROVIDER_OPS,
    binaryOps: INT_BINARY_PROVIDER_OPS,
    singleOps: INT_SINGLE_PROVIDER_OPS,
    minDefault: INT_MIN,
    maxDefault: INT_MAX,
  },
}

function isIn<T extends readonly string[]>(list: T, op: string): op is T[number] {
  return list.includes(op)
}

export type MathProviderJson = JsonContextFloatProvider | JsonContextIntProvider

type ProviderJson = MathProviderJson

function otherKind(kind: MathKind): MathKind {
  return kind === 'float' ? 'integer' : 'float'
}

function wrapConverted(toKind: MathKind, input: ProviderJson): ProviderJson {
  if (toKind === 'float') {
    return {
      type: 'from_int',
      input: input as JsonContextIntProvider,
    } as JsonContextFloatProvider
  }
  return {
    type: 'from_float',
    input: input as JsonContextFloatProvider,
  } as JsonContextIntProvider
}

function compileProvider(
  node: MathExpressionNode,
  kind: MathKind,
  chainStorage?: ChainStorageMap,
): ProviderJson {
  if (chainStorage) {
    const dp = chainStorage.get(node)
    if (dp) return storageProvider(dp)
  }

  if (ConversionNode.is(node)) {
    const [source] = node.children() as [MathExpressionNode]
    return wrapConverted(kind, compileProvider(source, otherKind(kind), chainStorage))
  }
  if (ConditionalNode.is(node)) {
    const [condition, onTrue, onFalse] = node.children() as [
      MathConditionNode,
      MathExpressionNode,
      MathExpressionNode,
    ]
    return {
      type: 'conditional',
      condition: compileCondition(condition),
      on_true: compileProvider(onTrue, kind),
      on_false: compileProvider(onFalse, kind),
    } as ProviderJson
  }
  if (StorageRefNode.is(node)) {
    return storageProvider(node.dataPoint as DataPointClass<'storage'>)
  }
  if (LiteralNode.is(node)) {
    return (kind === 'integer'
      ? new NBTInt(node.value)
      : new NBTFloat(node.value)) as ProviderJson
  }
  if (CopyNode.is(node)) {
    const [source] = node.children() as [MathExpressionNode]
    return compileProvider(source, kind)
  }
  if (ScoreboardRefNode.is(node)) {
    const score = scoreProvider(node.score)
    return kind === 'integer' ? score : wrapConverted('float', score)
  }
  if (RandomNode.is(node)) {
    const spec = PROVIDER_SPEC[kind]
    const min: JsonFloatRef | JsonIntRef = node.min
      ? compileOperand(node.min, kind)
      : spec.minDefault
    const max: JsonFloatRef | JsonIntRef = node.max
      ? compileOperand(node.max, kind)
      : spec.maxDefault
    return { type: 'uniform', min, max } as ProviderJson
  }
  if (BinaryOpNode.is(node)) {
    const [lhs, rhs] = node.children() as [MathExpressionNode, MathExpressionNode]
    const left = chainStorage
      ? compileProvider(lhs, kind, chainStorage)
      : compileOperand(lhs, kind)
    const right = compileOperand(rhs, kind)
    return binaryProvider(kind, node.op, left, right)
  }
  if (AggregateNode.is(node)) {
    const spec = PROVIDER_SPEC[kind]
    if (!isIn(spec.aggregateOps, node.op)) {
      throwUnsupportedOp(node.op, 'aggregate', kind)
    }
    const inputs = (node.children() as MathExpressionNode[]).map((n, i) => (
      i === 0 && chainStorage
        ? compileProvider(n, kind, chainStorage)
        : compileOperand(n, kind)
    )) as [ProviderJson, ...ProviderJson[]]
    return { type: node.op, inputs } as ProviderJson
  }
  if (UnaryOpNode.is(node)) {
    const spec = PROVIDER_SPEC[kind]
    if (!isIn(spec.singleOps, node.op)) {
      throwUnsupportedOp(node.op, 'single', kind)
    }
    const [operand] = node.children() as [MathExpressionNode]
    return {
      type: node.op,
      input: compileOperand(operand, kind),
    } as ProviderJson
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

function compileOperand(node: MathExpressionNode, kind: MathKind): ProviderJson {
  if (node.kind === kind) return compileProvider(node, kind)
  return wrapConverted(kind, compileProvider(node, otherKind(kind)))
}

export function compileMathExpressionToProvider(node: MathExpressionNode): MathProviderJson {
  return compileProvider(node, node.kind)
}

export function compileFloatProvider(node: MathExpressionNode): JsonContextFloatProvider {
  return compileProvider(node, 'float') as JsonContextFloatProvider
}

export function compileIntProvider(node: MathExpressionNode): JsonContextIntProvider {
  return compileProvider(node, 'integer') as JsonContextIntProvider
}

export type ChainStorageMap = Map<MathExpressionNode, DataPointClass<'storage'>>

export function compileWithChainReads(
  expression: MathExpressionNode,
  chainStorage: ChainStorageMap,
): MathProviderJson {
  return compileProvider(expression, expression.kind, chainStorage)
}

export function compileFloatWithChainReads(
  expression: MathExpressionNode,
  chainStorage: ChainStorageMap,
): JsonContextFloatProvider {
  return compileProvider(expression, 'float', chainStorage) as JsonContextFloatProvider
}

export function compileIntWithChainReads(
  expression: MathExpressionNode,
  chainStorage: ChainStorageMap,
): JsonContextIntProvider {
  return compileProvider(expression, 'integer', chainStorage) as JsonContextIntProvider
}

function binaryProvider(
  kind: MathKind,
  op: BinaryOp,
  left: ProviderJson,
  right: ProviderJson,
): ProviderJson {
  const spec = PROVIDER_SPEC[kind]
  if (isIn(spec.binaryOps, op)) {
    return { type: op, left, right } as ProviderJson
  }
  if (op === 'pow') {
    return { type: 'pow', base: left, exponent: right } as ProviderJson
  }
  throwUnsupportedOp(op, 'binary', kind)
}

export function compileFloatOperand(node: MathExpressionNode): JsonContextFloatProvider {
  return compileOperand(node, 'float') as JsonContextFloatProvider
}

export function compileIntOperand(node: MathExpressionNode): JsonContextIntProvider {
  return compileOperand(node, 'integer') as JsonContextIntProvider
}

function throwUnsupportedOp(
  op: string,
  operatorKind: 'binary' | 'aggregate' | 'single',
  family: MathKind,
): never {
  if (family === 'integer') {
    throw new Error(
      `MathProviderCompiler: ${operatorKind} '${op}' has no minecraft context-int provider.`
    )
  }
  throw new Error(
    `MathProviderCompiler: ${operatorKind} '${op}' has no minecraft context-float provider.`,
  )
}

function storagePath(dp: DataPointClass<'storage'>): NonEmptyString {
  const subPathRaw = Array.isArray(dp.path) ? dp.path.join('.') : String(dp.path ?? '')
  return (subPathRaw.length === 0 ? '.' : subPathRaw) as NonEmptyString
}

function storageProvider(dp: DataPointClass<'storage'>): ProviderJson {
  return {
    type: 'storage',
    storage: dp.currentTarget as NamespacedString,
    path: storagePath(dp),
  } as ProviderJson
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
