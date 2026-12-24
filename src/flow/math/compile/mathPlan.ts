import type { DataPointClass } from '../../../variables/Data'
import type { NamespacedString } from '../../../utils'
import type { MathFunctionNode, QueuedProvider } from '../ast/MathFunctionNode'
import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathKind } from '../ast/MathExpressionNode'
import type { JsonContextFloatProvider } from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type { JsonContextIntProvider } from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import { BinaryOpNode, AggregateNode } from '../ast/nodes/operators'
import { ConversionNode } from '../ast/nodes/conversion'
import { LiteralNode, ScoreboardRefNode, StorageRefNode } from '../ast/nodes/leaves'
import { rootFlow } from '../ast/rootFlow'
import { MathReturnNode } from '../ast/nodes/control'
import { compileBranchResult } from './branchCompiler'
import {
  compileFloatProvider,
  compileFloatWithChainReads,
  compileIntProvider,
  compileIntWithChainReads,
} from './mathProviderCompiler'
import type { ChainStorageMap } from './mathProviderCompiler'
import type { ChainUpdate, MathChainAnalysis } from '../visitors/mathChainAnalysis'
import type { SharedInputSlot } from './MathInvocationNode'

export type MathPlanTarget = 'result' | DataPointClass<'storage'>

export type MathPlanWrite = (
  | { type: 'constant', value: number, valueKind: MathKind, target: MathPlanTarget }
  | { type: 'provider', providerName: NamespacedString, valueKind: MathKind, target: MathPlanTarget }
  | { type: 'copy', source: DataPointClass<'storage'>, target: MathPlanTarget }
)

export interface MathPlan {
  /** Ordered writes for a scalar result. `target: 'result'` resolves to the bridge's result storage. */
  writes: MathPlanWrite[]
  /** Per-field output writes for a record result. Each `target: 'result'` resolves to its field storage. */
  fields?: Record<string, MathPlanWrite>
  /** Providers referenced by the plan's writes. */
  providers: Map<string, QueuedProvider>
}

function normalizedConstant(value: number, kind: MathKind): number {
  return kind === 'integer' ? Math.trunc(value) : Math.fround(value)
}

/**
 * Point a shared math block's input nodes at its own shared input storage
 * addresses before its AST is analyzed/lowered.
 */
export function applySharedInputs(
  fn: MathFunctionNode,
  sharedInputs: ReadonlyArray<SharedInputSlot>,
): void {
  for (const slot of sharedInputs) {
    const target = fn.inputs[slot.position]
    if (slot.kind === 'storage') {
      if (StorageRefNode.is(target)) target.dataPoint = slot.sharedDp
      continue
    }
    if (ScoreboardRefNode.is(target)) target.score = slot.sharedScore
  }
}

/**
 * Resolve a scalar math block's result expression from the analyzed AST:
 * folded constant first, then the returned handle's final chain update,
 * then the raw `return` value.
 */
export function resolveResultExpression(fn: MathFunctionNode): MathExpressionNode | undefined {
  if (fn.constantResult) return fn.constantResult
  const chain = fn.analyses.chain
  const returnHandle = fn.returnHandleNameResult
  if (chain && returnHandle !== null) {
    let latest: MathExpressionNode | undefined
    for (const update of chain.updates) {
      if (update.handleName === returnHandle) latest = update.expression
    }
    if (latest) return latest
  }
  const retNode = rootFlow(fn).returnNode
  if (MathReturnNode.is(retNode) && MathExpressionNode.is(retNode.value)) return retNode.value
  return undefined
}

function planInlinedOutput(
  fn: MathFunctionNode,
  options: {
    valueKind: MathKind
    expression?: MathExpressionNode
    constantNumber?: number
    providerSuffix: string
    inputShapeKey: string
    providers: Map<string, QueuedProvider>
    target?: MathPlanTarget
  },
): MathPlanWrite | undefined {
  const target = options.target ?? 'result'
  const { valueKind, expression, constantNumber, providerSuffix, inputShapeKey, providers } = options

  if (constantNumber !== undefined) {
    return {
      type: 'constant',
      value: normalizedConstant(constantNumber, valueKind),
      valueKind,
      target,
    }
  }
  if (!expression) return undefined
  if (LiteralNode.is(expression)) {
    return {
      type: 'constant',
      value: normalizedConstant(expression.value, valueKind),
      valueKind,
      target,
    }
  }
  if (StorageRefNode.is(expression)) {
    return {
      type: 'copy',
      source: expression.dataPoint as DataPointClass<'storage'>,
      target,
    }
  }

  const coerced = coerceToBlockKind(expression, valueKind)
  const providerName = buildProviderName(fn, providerSuffix, inputShapeKey)
  if (valueKind === 'integer') {
    providers.set(providerName, {
      name: providerName,
      kind: 'integer',
      json: compileIntProvider(coerced),
    })
  } else {
    providers.set(providerName, {
      name: providerName,
      kind: 'float',
      json: compileFloatProvider(coerced),
    })
  }
  return {
    type: 'provider',
    providerName,
    valueKind,
    target,
  }
}

/** Plan a scalar math block whose result is a single inline expression/constant. */
export function planScalarFallback(
  fn: MathFunctionNode,
  inputShapeKey: string,
): MathPlan {
  const providers = new Map<string, QueuedProvider>()
  const kind = fn.resultKind() ?? 'float'
  const write = planInlinedOutput(fn, {
    valueKind: kind,
    expression: resolveResultExpression(fn),
    providerSuffix: 'result',
    inputShapeKey,
    providers,
  })
  return {
    writes: write ? [write] : [],
    providers,
  }
}

function planRecordOutput(
  fn: MathFunctionNode,
  inputShapeKey: string,
): MathPlan {
  const providers = new Map<string, QueuedProvider>()
  const fields: Record<string, MathPlanWrite> = {}
  const outputs = fn.outputs as {
    kind: 'record'
    fields: Record<string, MathKind>
  }
  const retNode = rootFlow(fn).returnNode
  const record: Record<string, MathExpressionNode> = MathReturnNode.is(retNode)
    && !MathExpressionNode.is(retNode.value)
    ? retNode.value
    : {}

  for (const [fieldName, fieldKind] of Object.entries(outputs.fields)) {
    const branchJson = compileBranchResult(fn, fieldKind, fieldName)
    if (branchJson) {
      const providerName = buildProviderName(fn, `field_${fieldName}`, inputShapeKey)
      if (fieldKind === 'integer') {
        providers.set(providerName, {
          name: providerName,
          kind: 'integer',
          json: branchJson as JsonContextIntProvider,
        })
      } else {
        providers.set(providerName, {
          name: providerName,
          kind: 'float',
          json: branchJson as JsonContextFloatProvider,
        })
      }
      fields[fieldName] = {
        type: 'provider',
        providerName,
        valueKind: fieldKind,
        target: 'result',
      }
      continue
    }

    const fieldExpr = record[fieldName]
    const write = planInlinedOutput(fn, {
      valueKind: fieldKind,
      expression: MathExpressionNode.is(fieldExpr) ? fieldExpr : undefined,
      constantNumber: fn.recordConstantResult?.[fieldName],
      providerSuffix: `field_${fieldName}`,
      inputShapeKey,
      providers,
    })
    if (write) fields[fieldName] = write
  }

  return {
    writes: [],
    fields,
    providers,
  }
}

function planScalar(fn: MathFunctionNode, inputShapeKey: string): MathPlan {
  const providers = new Map<string, QueuedProvider>()
  const writes: MathPlanWrite[] = []
  const analysis = fn.chainAnalysisResult
  const chainReachability = fn.chainReachabilityResult
  const returnHandle = fn.returnHandleNameResult ?? null

  const handleStorageByHandle = new Map<string, DataPointClass<'storage'>>()
  for (const root of analysis.inputRoots) {
    const handleName = analysis.rootToId.get(root)
    if (!handleName) continue
    handleStorageByHandle.set(handleName, fn.getHandleStorage(handleName))
  }
  for (const root of analysis.chainStartRoots) {
    const handleName = analysis.rootToId.get(root)
    if (!handleName) continue
    handleStorageByHandle.set(handleName, fn.getHandleStorage(handleName))
  }

  const lastUpdateIndexByHandle = new Map<string, number>()
  analysis.updates.forEach((u, i) => {
    lastUpdateIndexByHandle.set(u.handleName, i)
  })
  const finalIndex = returnHandle
    ? lastUpdateIndexByHandle.get(returnHandle)
    : undefined
  const foldResultIntoFinal = finalIndex !== undefined

  const blockKind = fn.resultKind()
  const kind = blockKind ?? 'float'

  const chainStorages = new Map<ChainUpdate, ChainStorageMap>()
  for (const u of analysis.updates) {
    chainStorages.set(u, compileIncrementalProvider(
      u,
      analysis,
      handleStorageByHandle,
      chainReachability,
    ))
  }
  const readStorages = new Set<DataPointClass<'storage'>>()
  for (const map of chainStorages.values()) {
    for (const dp of map.values()) readStorages.add(dp)
  }
  const trailingCopyReadsLast = returnHandle !== null && !foldResultIntoFinal
  const lastUpdateIndex = analysis.updates.length - 1

  let lastCommand: { handleName: string, isFinalFold: boolean } | undefined
  let resultWritten = false

  analysis.updates.forEach((u, i) => {
    const isFinalOnReturn = i === finalIndex && foldResultIntoFinal
    const dataPoint = handleStorageByHandle.get(u.handleName)!
    if (
      !isFinalOnReturn
      && !readStorages.has(dataPoint)
      && !(trailingCopyReadsLast && i === lastUpdateIndex)
    ) {
      return
    }

    const providerName = buildProviderName(fn, `op_${i}`, inputShapeKey)
    const expression = isFinalOnReturn
      ? coerceToBlockKind(u.expression, blockKind)
      : u.expression
    const chainStorage = chainStorages.get(u)!
    const target: MathPlanTarget = isFinalOnReturn ? 'result' : dataPoint

    if (expression.kind === 'integer') {
      const json = u.isFirst
        ? compileIntProvider(
            substituteRoots(expression, analysis.rootToId, u.statesBefore),
          )
        : compileIntWithChainReads(expression, chainStorage)
      providers.set(providerName, { name: providerName, kind: 'integer', json })
      writes.push({
        type: 'provider',
        providerName,
        valueKind: 'integer',
        target,
      })
    } else {
      const json = u.isFirst
        ? compileFloatProvider(
            substituteRoots(expression, analysis.rootToId, u.statesBefore),
          )
        : compileFloatWithChainReads(expression, chainStorage)
      providers.set(providerName, { name: providerName, kind: 'float', json })
      writes.push({
        type: 'provider',
        providerName,
        valueKind: 'float',
        target,
      })
    }
    lastCommand = { handleName: u.handleName, isFinalFold: isFinalOnReturn }
    if (isFinalOnReturn) resultWritten = true
  })

  // A chain that folded completely to a literal has no updates to emit;
  // its returned literal is the result.
  if (fn.constantResult && analysis.updates.length === 0) {
    if (LiteralNode.is(fn.constantResult)) {
      const literal = coerceLiteralToBlockKind(fn.constantResult, blockKind)
      writes.push({
        type: 'constant',
        value: literal.value,
        valueKind: literal.kind,
        target: 'result',
      })
      resultWritten = true
      lastCommand = { handleName: 'const_result', isFinalFold: true }
    }
  }

  // A branch structure IS the result: emit its provider as a result write.
  const branchJson = blockKind === undefined
    ? undefined
    : compileBranchResult(fn, kind)
  if (branchJson) {
    const providerName = buildProviderName(fn, 'branch', inputShapeKey)
    if (kind === 'integer') {
      const json = branchJson as JsonContextIntProvider
      providers.set(providerName, { name: providerName, kind: 'integer', json })
      writes.push({
        type: 'provider',
        providerName,
        valueKind: 'integer',
        target: 'result',
      })
    } else {
      const json = branchJson as JsonContextFloatProvider
      providers.set(providerName, { name: providerName, kind: 'float', json })
      writes.push({
        type: 'provider',
        providerName,
        valueKind: 'float',
        target: 'result',
      })
    }
    resultWritten = true
  }

  const hasTrailingCopy = Boolean(
    returnHandle && lastCommand && !lastCommand.isFinalFold,
  )
  if (hasTrailingCopy) {
    const lastHandleDp = handleStorageByHandle.get(lastCommand!.handleName)!
    writes.push({
      type: 'copy',
      source: lastHandleDp,
      target: 'result',
    })
    resultWritten = true
  }

  if (!resultWritten) {
    const write = planInlinedOutput(fn, {
      valueKind: kind,
      expression: resolveResultExpression(fn),
      providerSuffix: 'result',
      inputShapeKey,
      providers,
    })
    if (write) writes.push(write)
  }

  return {
    writes,
    providers,
  }
}

export function planMathFunction(
  fn: MathFunctionNode,
  inputShapeKey: string,
): MathPlan {
  if (fn.outputs.kind === 'record') {
    return planRecordOutput(fn, inputShapeKey)
  }

  const isExpressionOnly =
    fn.body.length === 1
    && MathReturnNode.is(fn.body[0])
  if (isExpressionOnly) {
    return planScalarFallback(fn, inputShapeKey)
  }

  return planScalar(fn, inputShapeKey)
}

export function compileIncrementalProvider(
  update: ChainUpdate,
  analysis: MathChainAnalysis,
  handleStorageByHandle: Map<string, DataPointClass<'storage'>>,
  chainNodesByRoot: Map<MathExpressionNode, Set<MathExpressionNode>>,
): ChainStorageMap {
  const expression = update.expression
  const rootKeys = new Set(analysis.rootToId.keys())
  const owningRoot = new Map<MathExpressionNode, MathExpressionNode>()
  for (const root of rootKeys) owningRoot.set(root, root)
  for (const node of chainNodesByRoot.values()) {
    for (const candidate of node) {
      if (owningRoot.has(candidate)) continue
      const or = owningRootOf(candidate, rootKeys)
      if (or) owningRoot.set(candidate, or)
    }
  }

  const nodeToStorage = new Map<MathExpressionNode, DataPointClass<'storage'>>()
  for (const [node, root] of owningRoot) {
    if (analysis.transients.has(node)) continue
    if (node === expression) continue
    if (analysis.inputRoots.has(node)) continue
    const handle = analysis.rootToId.get(root)
    if (!handle) continue
    const dp = handleStorageByHandle.get(handle)
    if (!dp) continue
    nodeToStorage.set(node, dp)
  }
  return nodeToStorage
}

function owningRootOf(
  node: MathExpressionNode,
  roots: Set<MathExpressionNode>,
): MathExpressionNode | undefined {
  if (roots.has(node)) return node
  if (BinaryOpNode.is(node) && node.operands[0]) {
    return owningRootOf(node.operands[0], roots)
  }
  if (AggregateNode.is(node) && node.inputs[0]) {
    return owningRootOf(node.inputs[0], roots)
  }
  if (ConversionNode.is(node)) {
    return owningRootOf(node.source, roots)
  }
  return undefined
}

function substituteRoots(
  expression: MathExpressionNode,
  rootToId: Map<MathExpressionNode, string>,
  stateSnapshot: Map<MathExpressionNode, MathExpressionNode>,
): MathExpressionNode {
  const id = rootToId.get(expression)
  if (id !== undefined) {
    return stateSnapshot.get(expression) ?? expression
  }
  return expression.mapChildren((child) =>
    substituteRoots(child as MathExpressionNode, rootToId, stateSnapshot),
  ) as MathExpressionNode
}

function coerceToBlockKind(
  expression: MathExpressionNode,
  blockKind: MathKind | undefined,
): MathExpressionNode {
  if (!blockKind || expression.kind === blockKind) return expression
  return new ConversionNode(expression.sandstoneCore, expression, blockKind)
}

function coerceLiteralToBlockKind(
  literal: LiteralNode,
  blockKind: MathKind | undefined,
): LiteralNode {
  if (!blockKind || literal.kind === blockKind) return literal
  const value = blockKind === 'integer'
    ? Math.trunc(literal.value)
    : Math.fround(literal.value)
  return new LiteralNode(literal.sandstoneCore, value, blockKind)
}

export function buildProviderName(
  fn: MathFunctionNode,
  suffix: string,
  inputShapeKey: string,
): NamespacedString {
  let hash = 0x811c9dc5
  for (let i = 0; i < inputShapeKey.length; i++) {
    hash ^= inputShapeKey.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const safeShape = (hash >>> 0).toString(36).padStart(8, '0')
  const namespace = fn.sandstoneCore.pack.defaultNamespace
  return `${namespace}:math_${fn.resourceName ?? '0'}_${suffix}_${safeShape}` as NamespacedString
}
