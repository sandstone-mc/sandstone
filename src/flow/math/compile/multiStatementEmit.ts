import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { DataPointClass } from '../../../variables/Data'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathKind } from '../ast/MathExpressionNode'
import type { NamespacedString } from '../../../utils'
import { BinaryOpNode, AggregateNode, UnaryOpNode } from '../ast/nodes/operators'
import { compileBranchResult } from './branchCompiler'
import { ConversionNode } from '../ast/nodes/conversion'
import { LiteralNode, StorageRefNode } from '../ast/nodes/leaves'
import { MathReturnNode } from '../ast/nodes/control'
import type { QueuedProvider } from '../ast/MathFunctionNode'
import type { ChainStorageMap } from './mathProviderCompiler'
import type { JsonContextFloatProvider } from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type { JsonContextIntProvider } from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import {
  compileFloatProvider,
  compileFloatWithChainReads,
  compileIntProvider,
  compileIntWithChainReads,
} from './mathProviderCompiler'
import type { ChainUpdate, MathChainAnalysis } from '../visitors/mathChainAnalysis'
import { runDefaultMathVisitors } from '../visitors'
import { SharedInputSlot } from './MathInvocationNode';

export interface MultiStatementEmit {
  commands: Array<{
    handleName: string
    dataPoint: DataPointClass<'storage'>
    providerName: NamespacedString
    kind: MathKind
    /**
     * True when this command writes to its bridge's per-call `resultDataPoint` (final-fold path).
     */
    isFinalFold?: boolean
    /**
     * When set, the emitter writes the literal value via
     * `data modify ... set value Nf` and skips the provider
     * lookup. Constant folding produces this when the math
     * function's return is a single literal.
     */
    isConstant?: MathExpressionNode
  }>
  providers: Map<string, QueuedProvider>
  resultDataPoint: DataPointClass<'storage'>
  returnHandleName: string | null
}

export function planMultiStatementEmit(
  _core: SandstoneCore,
  fn: MathFunctionNode,
  options: {
    callIdx: number
    useCallNamespace: boolean
    sharedInputs?: ReadonlyArray<import('./MathInvocationNode').SharedInputSlot>
    resultDataPoint?: DataPointClass<'storage'>
  },
): MultiStatementEmit {
  const { callIdx, useCallNamespace, sharedInputs } = options

  const resultDataPoint =
    options.resultDataPoint ?? fn.getResultStorage(callIdx, useCallNamespace)

  return buildPlan(_core, fn, {
    callIdx,
    useCallNamespace,
    sharedInputs,
    resultDataPoint,
    inputShapeKey: '',
  })
}

export interface SharedPlanContent {
  resultProvider?: {
    name: NamespacedString
    kind: MathKind
    json: JsonContextFloatProvider | JsonContextIntProvider
  }
  commands: Array<{
    handleName: string
    providerName: NamespacedString
    kind: MathKind
    isFinalFold: boolean
    isConstant?: MathExpressionNode
  }>
  providers: Map<string, QueuedProvider>
  handleStorageByHandle: Map<string, DataPointClass<'storage'>>
  returnHandleName: string | null
  chainReachability: Map<MathExpressionNode, Set<MathExpressionNode>>
}

function buildPlan(
  _core: SandstoneCore,
  fn: MathFunctionNode,
  options: {
    callIdx: number
    useCallNamespace: boolean
    sharedInputs?: ReadonlyArray<import('./MathInvocationNode').SharedInputSlot>
    resultDataPoint: DataPointClass<'storage'>
    inputShapeKey: string
  },
): MultiStatementEmit {
  runDefaultMathVisitors(fn)

  if (options.sharedInputs && options.sharedInputs.length > 0) {
    for (const slot of options.sharedInputs) {
      if (slot.kind !== 'storage') continue
      const target = fn.inputs[slot.position]
      if (!StorageRefNode.is(target)) continue
      target.dataPoint = slot.sharedDp
    }
  }

  const analysis = fn.chainAnalysisResult
  const returnHandle = fn.returnHandleNameResult
  const chainReachability = fn.analyses.get('chainReachability') as
    Map<MathExpressionNode, Set<MathExpressionNode>>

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

  const plan: MultiStatementEmit = {
    commands: [],
    providers: new Map(),
    resultDataPoint: options.resultDataPoint,
    returnHandleName: returnHandle,
  }

  const blockKind = blockKindOf(fn)

  analysis.updates.forEach((u, i) => {
    const isFinalOnReturn = i === finalIndex
    const dataPoint: DataPointClass<'storage'> =
      isFinalOnReturn && foldResultIntoFinal
        ? options.resultDataPoint
        : handleStorageByHandle.get(u.handleName)!
    const providerName = buildProviderName(fn, `op_${i}`, options.inputShapeKey)

    if (u.handleName === 'const_result' && LiteralNode.is(u.expression)) {
      const literal = coerceLiteralToBlockKind(u.expression, blockKind)
      plan.commands.push({
        handleName: u.handleName,
        dataPoint,
        providerName,
        kind: literal.kind,
        isFinalFold: true,
        isConstant: literal,
      })
      return
    }
    const expression = isFinalOnReturn && foldResultIntoFinal
      ? coerceToBlockKind(u.expression, blockKind)
      : u.expression
    const chainStorage = compileIncrementalProvider(
      u,
      analysis,
      handleStorageByHandle,
      chainReachability,
    )
    if (expression.kind === 'integer') {
      const json = u.isFirst
        ? compileIntProvider(
            substituteRoots(expression, analysis.rootToId, u.statesBefore),
          )
        : compileIntWithChainReads(expression, chainStorage)
      plan.commands.push({
        handleName: u.handleName,
        dataPoint,
        providerName,
        kind: 'integer',
      })
      plan.providers.set(providerName, { name: providerName, kind: 'integer', json })
      return
    }
    const json = u.isFirst
      ? compileFloatProvider(
          substituteRoots(expression, analysis.rootToId, u.statesBefore),
      )
      : compileFloatWithChainReads(expression, chainStorage)
    plan.commands.push({
      handleName: u.handleName,
      dataPoint,
      providerName,
      kind: 'float',
    })
    plan.providers.set(providerName, { name: providerName, kind: 'float', json })
  })

  return plan
}

// TODO: This function and the above function should be merged
export function buildSharedPlanContent(
  _core: SandstoneCore,
  fn: MathFunctionNode,
  options: {
    callIdx: number
    useCallNamespace: boolean
    sharedInputs?: ReadonlyArray<SharedInputSlot>
    inputShapeKey: string
  },
): SharedPlanContent {
  const { useCallNamespace, sharedInputs } = options
  void useCallNamespace

  if (sharedInputs && sharedInputs.length > 0) {
    for (const slot of sharedInputs) {
      if (slot.kind !== 'storage') continue
      const target = fn.inputs[slot.position]
      if (!StorageRefNode.is(target)) continue
      target.dataPoint = slot.sharedDp
    }
  }

  runDefaultMathVisitors(fn)

  // Inline-able: after the visitor pipeline runs, the body is a single `return <expression>`.
  // `MathLoopUnrollVisitor` has already lowered any loop into the returned expression (its chain
  // copies and folded final iteration), so a loop block reaches here as straight-line code too.
  // A block that still has a top-level `if`/`switch` (a branch whose structure IS the result) keeps
  // those as body statements and stays on the plan path, where `compileBranchResult` folds it into
  // one `conditional` / `number_dispatcher` provider. Either way each output becomes one
  // self-contained provider — the difference is only which expression is compiled.
  const isExpressionOnly =
    fn.body.length === 1
    && MathReturnNode.is(fn.body[0])
  if (isExpressionOnly) {
    return {
      commands: [],
      providers: new Map(),
      handleStorageByHandle: new Map(),
      returnHandleName: null,
      chainReachability: new Map(),
    }
  }

  const analysis = fn.chainAnalysisResult
  const chainReachability = fn.analyses.get('chainReachability') as
    Map<MathExpressionNode, Set<MathExpressionNode>>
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

  // Determine which update is the final fold.
  const lastUpdateIndexByHandle = new Map<string, number>()
  analysis.updates.forEach((u, i) => {
    lastUpdateIndexByHandle.set(u.handleName, i)
  })
  const finalIndex = returnHandle
    ? lastUpdateIndexByHandle.get(returnHandle)
    : undefined
  const foldResultIntoFinal = finalIndex !== undefined

  const content: SharedPlanContent = {
    commands: [],
    providers: new Map(),
    handleStorageByHandle,
    returnHandleName: returnHandle,
    chainReachability: chainReachability ?? new Map(),
  }

  const blockKind = blockKindOf(fn)

  const kind = blockKind ?? 'float'
  const branchJson = fn.outputs.kind === 'record'
    ? undefined
    : compileBranchResult(fn, kind)
  if (branchJson) {
    const providerName = buildProviderName(fn, 'branch', options.inputShapeKey)
    if (kind === 'integer') {
      const json = branchJson as JsonContextIntProvider
      content.resultProvider = { name: providerName, kind, json }
      content.providers.set(providerName, { name: providerName, kind: 'integer', json })
    } else {
      const json = branchJson as JsonContextFloatProvider
      content.resultProvider = { name: providerName, kind, json }
      content.providers.set(providerName, { name: providerName, kind: 'float', json })
    }
  }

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

  analysis.updates.forEach((u, i) => {
    const isFinalOnReturn = i === finalIndex && foldResultIntoFinal
    const dataPoint: DataPointClass<'storage'> = handleStorageByHandle.get(u.handleName)!
    if (
      !isFinalOnReturn
      && u.handleName !== 'const_result'
      && !readStorages.has(dataPoint)
      && !(trailingCopyReadsLast && i === lastUpdateIndex)
    ) {
      return
    }
    const providerName = buildProviderName(fn, `op_${i}`, options.inputShapeKey)
    if (u.handleName === 'const_result' && LiteralNode.is(u.expression)) {
      const literal = coerceLiteralToBlockKind(u.expression, blockKind)
      content.commands.push({
        handleName: u.handleName,
        providerName,
        kind: literal.kind,
        isFinalFold: true,
        isConstant: literal,
      })
      return
    }
    const expression = isFinalOnReturn
      ? coerceToBlockKind(u.expression, blockKind)
      : u.expression

    const chainStorage = chainStorages.get(u)!
    if (expression.kind === 'integer') {
      const json = u.isFirst
        ? compileIntProvider(
            substituteRoots(expression, analysis.rootToId, u.statesBefore),
          )
        : compileIntWithChainReads(expression, chainStorage)
      content.commands.push({
        handleName: u.handleName,
        providerName,
        kind: 'integer',
        isFinalFold: isFinalOnReturn,
      })
      content.providers.set(providerName, { name: providerName, kind: 'integer', json })
      return
    }
    const json = u.isFirst
      ? compileFloatProvider(
          substituteRoots(expression, analysis.rootToId, u.statesBefore),
      )
      : compileFloatWithChainReads(expression, chainStorage)
    content.commands.push({
      handleName: u.handleName,
      providerName,
      kind: 'float',
      isFinalFold: isFinalOnReturn,
    })
    content.providers.set(providerName, { name: providerName, kind: 'float', json })
  })

  return content
}

export function compileIncrementalProvider(
  update: ChainUpdate,
  analysis: MathChainAnalysis,
  handleStorageByHandle: Map<string, DataPointClass<'storage'>>,
  chainNodesByRoot: Map<MathExpressionNode, Set<MathExpressionNode>>,
): ChainStorageMap {
  const expression = update.expression
  // Compute each chain node's "owning root". The FIRST root
  // reachable by walking backward through operands[0]/inputs[0],
  // stopping at the node itself if it IS a root. This gives every
  // node an unambiguous primary chain (BinOp[0] is funny's root
  // despite using CopyNode[0] in its construction; BinOp[1] is rx's
  // chain state).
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
    // Only skip `inputRoots`, these represent the BASELINE value of a
    // chain, not a previous chain update, they capture a snapshot of
    // their operands at construction time, before any subsequent
    // mutation overwrites the source chain's storage.
    if (analysis.inputRoots.has(node)) continue
    const handle = analysis.rootToId.get(root)
    if (!handle) continue
    const dp = handleStorageByHandle.get(handle)
    if (!dp) continue
    nodeToStorage.set(node, dp)
  }
  return nodeToStorage
}

// TODO: Should we be recursing for this or should we be assembling this data as we go?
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
  if (BinaryOpNode.is(expression)) {
    const newL = substituteRoots(expression.operands[0], rootToId, stateSnapshot)
    const newR = substituteRoots(expression.operands[1], rootToId, stateSnapshot)
    if (newL === expression.operands[0] && newR === expression.operands[1]) return expression
    return new BinaryOpNode(expression.sandstoneCore, expression.op, [newL, newR], expression.kind)
  }
  if (AggregateNode.is(expression)) {
    const newInputs = expression.inputs.map((n) =>
      substituteRoots(n, rootToId, stateSnapshot),
    )
    if (newInputs.every((n, i) => n === expression.inputs[i])) return expression
    return new AggregateNode(expression.sandstoneCore, expression.op, newInputs, expression.kind)
  }
  if (UnaryOpNode.is(expression)) {
    const newOperand = substituteRoots(expression.operand, rootToId, stateSnapshot)
    if (newOperand === expression.operand) return expression
    return new UnaryOpNode(expression.sandstoneCore, expression.op, newOperand)
  }
  if (ConversionNode.is(expression)) {
    const newSource = substituteRoots(expression.source, rootToId, stateSnapshot)
    if (newSource === expression.source) return expression
    return new ConversionNode(expression.sandstoneCore, newSource, expression.targetKind)
  }
  return expression
}

// TODO: This is an indirection anti-pattern, this function shouldn't exist
function blockKindOf(fn: MathFunctionNode): MathKind | undefined {
  return fn.outputs.kind === 'scalar' ? fn.outputs.value : undefined
}

export function coerceToBlockKind(
  expression: MathExpressionNode,
  blockKind: MathKind | undefined,
): MathExpressionNode {
  if (!blockKind || expression.kind === blockKind) return expression
  return new ConversionNode(expression.sandstoneCore, expression, blockKind)
}

export function coerceLiteralToBlockKind(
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
  // TODO: Use a hashing utility instead of rolling our own like this
  // Short hash of the input shape key (8 chars of [a-z0-9]) —
  // the full key can be long (one entry per input position with
  // type/value pairs), and provider names end up as filenames via
  // `registerQueuedProviders` → `NumberProvider`. Two bridges with
  // semantically equivalent shapes hash to the same value, so they
  // collapse to one provider file; different shapes hash to
  // different values, so they get distinct files.
  //
  // FNV-1a 32-bit hash, base-36 encoded, zero-padded to 8 chars.
  let hash = 0x811c9dc5
  for (let i = 0; i < inputShapeKey.length; i++) {
    hash ^= inputShapeKey.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const safeShape = (hash >>> 0).toString(36).padStart(8, '0')
  const namespace = fn.sandstoneCore.pack.defaultNamespace
  return `${namespace}:math_${fn.resourceName ?? '0'}_${suffix}_${safeShape}` as NamespacedString
}