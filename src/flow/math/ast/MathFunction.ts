import { Float, Integer, _RawFloatHandle, _RawIntegerHandle } from './handles'
import { DataPointClass, IntegerDataPointClass } from '../../../variables/Data'
import { Score } from '../../../variables/Score'
import type { MathFunctionOutputs } from './MathFunctionNode'
import { MathFunctionNode, assertValidOutputFieldNames } from './MathFunctionNode'
import { LiteralNode, ScoreboardRefNode } from './nodes/leaves'
import { MathReturnNode } from './nodes/control'
import type { MathNode } from './MathNode'
import type { FloatNumberProviderClass, IntegerNumberProviderClass } from 'sandstone/core'
import { runDefaultMathVisitors } from '../visitors'
import { compileFloatProvider, compileIntProvider } from '../compile/mathProviderCompiler'
import { registerProvider } from '../compile/providerRegistration'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MCFunctionNode } from 'sandstone/core'
import { MathExpressionNode } from './MathExpressionNode'
import type { MathKind } from './MathExpressionNode'
import { makeClassCallable } from '../../../utils'
import type { MakeInstanceCallable } from '../../../utils'
import type { NBTSerializable } from '../../../arguments'
import { NBTByte, NBTDouble, NBTFloat, NBTInt, NBTShort } from '../../../variables/nbt/NBTs'
import type { MathSchemaValue } from '../../math/Math'
import { SandstoneMath } from '../../math/Math'
import { StorageRefNode } from './nodes/leaves'
import { DataPointPickClass } from 'sandstone/core'
import { MathInvocationNode as MathInvocationBridgeNode, SharedInputSlot } from '../compile/MathInvocationNode'
import { computeInputShapeKey } from '../compile/groupBridges'

type MathInput = number | Float | Integer | DataPointClass | DataPointPickClass | Score | NBTNumber

/**
 * Numeric NBT values accepted as math-block inputs.
 */
type NBTNumber = NBTInt | NBTByte | NBTShort | NBTFloat | NBTDouble

/**
 * The integer-valued subset of {@link NBTNumber}.
 */
type NBTIntNumber = NBTInt | NBTByte | NBTShort

/**
 * The float-valued subset of {@link NBTNumber}.
 */
type NBTFloatNumber = NBTFloat | NBTDouble

type MathInputs = readonly (Float | Integer)[]

type ExpandInputs<T> = {
  [K in keyof T]: T[K] extends Float
    ? Float | number | DataPointClass | DataPointPickClass | NBTFloatNumber
    : T[K] extends Integer
      ? Integer | IntegerDataPointClass | Score | NBTIntNumber
      : T[K]
}

export type MathOptions = {
  /**
   * Fires once, synchronously, after the `MathFunctionNode` AST is fully 
   * populated (user callback returned) and before the math stack is popped.
   * Use for inspection / debug logging of the generated AST
   */
  onInitialAST?: (ast: MathFunctionNode) => void
  /**
   * Use Minecraft's raw `sin`/`cos` number providers instead of the
   * discarded-angle-corrected lookup that `math.sine` / `math.cosine` use by
   * default.
   *
   * The built-ins read a 65536-entry lookup table and are off by up to ~`1e-4`.
   * The default corrects that with the discarded angle and reaches the float32
   * floor (~`5e-7`) for a handful more arithmetic ops, so this trades accuracy
   * for a slightly smaller provider tree.
   *
   * Defaults to `false` (corrected lookup).
   */
  useVanillaTrig?: boolean
}

class _RawMathFunction<P extends readonly MathInput[], R> {
  /**
   * Per-input-shape AST cache. Each unique input shape (see
   * `compile/groupBridges.ts#computeInputShapeKey`) gets its own
   * `MathFunctionNode` built once and reused by subsequent calls
   * with matching shapes. Different shapes → different ASTs (each
   * AST captures the actual constant / DataPoint identity at the
   * point of construction).
   */
  private _nodesByShape: Map<string, MathFunctionNode> = new Map()

  /**
   * Increments per `__call__`. Used to detect when a math fn is 
   * called multiple times so the emitter can allocate a shared
   * input address (single-call math uses the caller's DataPoint/constants directly).
   *
   * TODO: This needs to work for more than just single-input, if it does then the rest of this comment should be removed
   * 
   * Only the FIRST input's DataPoint is shared. A math fn with
   * multiple inputs would need N shared addresses; out of scope for
   * v1 where the math fn is single-input per the test shape.
   */
  private _invocationCount = 0

  /**
   * Per-input shared DataPoints for storage-typed inputs, keyed by
   * input position. Lazily allocated on the first invocation for each
   * storage-typed input. Non-storage inputs (literals, future scores)
   * leave their slot undefined.
   *
   * Multi-call math reads each storage input from its shared address
   * so the providers (which are deduplicated across calls) can
   * reference a single stable path per input. Single-call math
   * skips the copies and reads the caller's DataPoint directly.
   */
  private _sharedStorageInputs: DataPointClass<'storage'>[] = []

  // TODO: Remove this in favor of `onConflict: 'rename'` if possible
  /**
   * Counter for the provider resources `toProvider` creates.
   */
  private _providerCount = 0

  private readonly _resourceKey: string

  constructor(
    public sandstoneCore: SandstoneCore,
    public outputs: R,
    public callback: (_math: SandstoneMath<unknown>, ...inputs: P) => void,
    public readonly options?: MathOptions,
    private _lastReboundStarts?: Array<MathExpressionNode>,
  ) {
    this._resourceKey = String(this.sandstoneCore.mathInstanceCount++)

    if (!Array.isArray(typeof this.outputs) && Object.getPrototypeOf(this.outputs) === Object.prototype) {
      assertValidOutputFieldNames(Object.keys(this.outputs as Record<string, unknown>))
    }

    // funny typehack
    Object.defineProperty(this, 'toProvider', {
      value: (...args: ExpandInputs<P>) => this._toProvider(...args),
      enumerable: false,
      configurable: true,
      writable: false,
    })
  }

  private computeOutputsRecord(): MathFunctionOutputs {
    if (this.outputs === Float) {
      return { kind: 'scalar', value: 'float' }
    }
    if (this.outputs === Integer) {
      return { kind: 'scalar', value: 'integer' }
    }
    const fields: Record<string, MathKind> = {}
    for (const [k, v] of Object.entries(this.outputs as Record<string, typeof _RawFloatHandle | typeof _RawIntegerHandle>)) {
      fields[k] = v === _RawFloatHandle ? 'float' : 'integer'
    }
    return { kind: 'record', fields }
  }

  /**
   * Build (or fetch from cache) the AST for the given input shape. One AST per unique input shape.
   */
  private buildAst(inputs: P): MathFunctionNode {
    const shapeKey = computeInputShapeKey(this._lastReboundStarts ?? [])
    const cached = this._nodesByShape.get(shapeKey)
    if (cached) return cached

    const node = new MathFunctionNode(
      this.sandstoneCore,
      this._lastReboundStarts ?? [],
      this.computeOutputsRecord(),
    )
    node.resourceName = this._resourceKey
    node.options = this.options
    for (const startNode of this._lastReboundStarts ?? []) {
      const cls = startNode.constructor.name
      const nextIndex = node.perClassCounters.get(cls) ?? 0
      startNode.index = nextIndex
      node.perClassCounters.set(cls, nextIndex + 1)
      if (!node.allNodes.includes(startNode)) {
        node.allNodes.unshift(startNode)
      }
    }
    try {
      const helper = new SandstoneMath<unknown>(this.sandstoneCore, this.options?.useVanillaTrig ?? false)
      this.callback(helper, ...inputs)
      this.verifyReturned(node)
      // TODO: Only call this once per math block
      this.options?.onInitialAST?.(node)
    } finally {
      node.dispose()
    }
    this._nodesByShape.set(shapeKey, node)
    return node
  }

  private verifyReturned(node: MathFunctionNode) {
    const outputs = node.outputs
    const returns = findReturnNodes(node)
    if (returns.length === 0) return

    if (outputs.kind === 'scalar') {
      for (const ret of returns) {
        if (!MathExpressionNode.is(ret.value)) continue
      }
      return
    }

    for (const ret of returns) {
      const value = ret.value
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      for (const [field] of Object.entries(outputs.fields)) {
        const fieldValue = (value as Record<string, unknown>)[field]
        if (!MathExpressionNode.is(fieldValue)) continue
      }
    }
  }

  __call__ = <T extends P>(...inputs: ExpandInputs<T>): MathSchemaValue<R> => {
    const rebound = inputs.map((i) => this.rebindInput(i))
    this._lastReboundStarts = rebound.map((h) => h.startNode)
    const node = this.buildAst(rebound as unknown as P)
    const currentFn = this.sandstoneCore.currentMCFunction
    if (!currentFn) {
      throw new Error('_.Math(...)() must be called inside an MCFunction body')
    }
    const callIdx = this._invocationCount
    const slots: SharedInputSlot[] = []
    rebound.forEach((h, i) => {
      const startNode = h.startNode
      if (!StorageRefNode.is(startNode)) return
      const callerDp = startNode.dataPoint as DataPointClass<'storage'>
      if (!this._sharedStorageInputs[i]) {
        this._sharedStorageInputs[i] = node.getSharedInputStorage(i)
      }
      slots.push({
        position: i,
        kind: 'storage',
        callerDp,
        sharedDp: this._sharedStorageInputs[i]!,
      })
    })
    const useCallNamespace = callIdx > 0
    this._invocationCount++
    node.invocationCount = this._invocationCount

    const bridge = new MathInvocationBridgeNode(
      this.sandstoneCore,
      node,
      currentFn as MCFunctionNode,
    )
    bridge.callIdx = callIdx
    bridge.useCallNamespace = useCallNamespace
    bridge.inputs = slots
    bridge.reboundInputs = (this._lastReboundStarts ?? [])
    currentFn.appendNode(bridge)

    return this.makeDeferredResult(node, callIdx, useCallNamespace, bridge)
  }

  private _toProvider(...args: ExpandInputs<P>): FloatNumberProviderClass | IntegerNumberProviderClass {
    const outputs = this.computeOutputsRecord()
    if (outputs.kind !== 'scalar') {
      throw new Error(
        '[SandstoneMath#toProvider] A math block with multiple outputs cannot become a single number provider.',
      )
    }

    const rebound = args.map((i) => this.rebindInput(i as MathInput))
    this._lastReboundStarts = rebound.map((h) => h.startNode)
    const node = this.buildAst(rebound as unknown as P)

    runDefaultMathVisitors(node)
    const analysis = node.chainAnalysisResult
    const returnHandle = node.returnHandleNameResult
    let expression: MathExpressionNode | undefined
    for (const update of analysis.updates) {
      if (returnHandle !== null && update.handleName === returnHandle) {
        expression = update.expression
      }
    }
    if (expression === undefined) {
      const ret = node.body.find((n) => MathReturnNode.is(n))
      if (ret && MathExpressionNode.is(ret.value)) {
        expression = ret.value
      }
    }
    if (expression === undefined) {
      throw new Error(
        'Math.toProvider: the math block has no returned expression to convert.',
      )
    }

    const name = `math_${this._resourceKey}_provider_${this._providerCount++}`
    const family = outputs.value === 'integer' ? 'integer' : 'float'
    const compiled = (family === 'integer'
      ? compileIntProvider(expression)
      : compileFloatProvider(expression))
    return registerProvider(this.sandstoneCore, family, name, compiled)
  }

  /**
   * Rebind a single input value to its matching Float/Integer handle.
   */
  private rebindInput(input: MathInput): Float | Integer {
    if (typeof input === 'number') {
      const lit = new LiteralNode(this.sandstoneCore, input, 'float')
      return new _RawFloatHandle(lit)
    }
    if ('node' in input && 'binding' in input) {
      return input as Float | Integer
    }
    if (
      input instanceof NBTInt
      || input instanceof NBTByte
      || input instanceof NBTShort
    ) {
      return new _RawIntegerHandle(
        new LiteralNode(this.sandstoneCore, input.value, 'integer'),
      )
    }
    if (input instanceof NBTFloat || input instanceof NBTDouble) {
      return new _RawFloatHandle(
        new LiteralNode(this.sandstoneCore, input.value, 'float'),
      )
    }
    if (input instanceof IntegerDataPointClass) {
      return new _RawIntegerHandle(
        new StorageRefNode(this.sandstoneCore, input as DataPointClass, 'integer'),
      )
    }
    if (input instanceof DataPointClass || '_toDataPoint' in input) {
      return new _RawFloatHandle(
        new StorageRefNode(this.sandstoneCore, input as DataPointClass, 'float'),
      )
    }
    if (input instanceof Score) {
      return new _RawIntegerHandle(new ScoreboardRefNode(this.sandstoneCore, input))
    }
    throw new Error(
      `Math input: unrecognized input type ${
        (input as { constructor?: { name?: string } }).constructor?.name ?? typeof input
      }`,
    )
  }

  /**
   * Each output field gets a `Float`/`Integer` handle wrapping a `StorageRefNode`.
   * 
   * TODO: Below is cursed and needs investigation
   * 
   * The path encodes the instance's unique key + field so the lowerer can find it.
   */
  private makeDeferredResult(
    node: MathFunctionNode,
    callIdx: number,
    useCallNamespace: boolean,
    bridge: MathInvocationBridgeNode,
  ): MathSchemaValue<R> {
    if (this.outputs === Float) {
      const dp = node.getResultStorage(callIdx, useCallNamespace)
      const ref = new StorageRefNode(this.sandstoneCore, dp, 'float')
      const handle = new _RawFloatHandle(ref)
      handle._isOutput = true
      handle._invocation = bridge
      return handle as unknown as MathSchemaValue<R>
    }
    if (this.outputs === Integer) {
      const dp = node.getResultStorage(callIdx, useCallNamespace)
      const ref = new StorageRefNode(this.sandstoneCore, dp, 'integer')
      const handle = new _RawIntegerHandle(ref)
      handle._isOutput = true
      handle._invocation = bridge
      return handle as unknown as MathSchemaValue<R>
    }
    // TODO: what
    // Record outputs (`{x, y, z}`) — each field has its own storage
    // path. The plan/compiler doesn't currently drive per-field
    // lowering; these DataPoints are allocated here so the caller's
    // `.data().select(field)` reads work today. Per-field path
    // construction stays inline (and uses `DataVariable` so suffixing
    // is consistent) — when the compiler grows record-output support,
    // funnel the per-field allocations through a single helper on
    // `MathFunctionNode` and have the compiler reuse the resulting
    // DataPoint references.
    const suffix = useCallNamespace ? `_${callIdx}` : ''
    const baseName = `math_${this._resourceKey}`
    const result: Record<string, _RawFloatHandle | _RawIntegerHandle> = {}
    for (const [k, v] of Object.entries(this.outputs as Record<string, typeof _RawFloatHandle | typeof _RawIntegerHandle>)) {
      const kind: MathKind = v === _RawFloatHandle ? 'float' : 'integer'
      const dp = this.sandstoneCore.pack.DataVariable(undefined, `${baseName}_${k}${suffix}`)
      const ref = new StorageRefNode(this.sandstoneCore, dp, kind)
      const handle = kind === 'float' ? new _RawFloatHandle(ref) : new _RawIntegerHandle(ref)
      handle._isOutput = true
      handle._invocation = bridge
      handle._outputField = k
      node.fieldResultRoots.set(k, ref)
      if (!node.allNodes.includes(ref)) {
        node.allNodes.unshift(ref)
      }
      result[k] = handle
    }
    return result as unknown as MathSchemaValue<R>
  }
}

// TODO: Build and keep a Set of these on the MathFunctionNode so we can remove this
function findReturnNodes(node: MathFunctionNode): MathReturnNode[] {
  const found: MathReturnNode[] = []
  const walk = (body: MathNode[]) => {
    for (const child of body) {
      if (MathReturnNode.is(child)) {
        found.push(child)
        continue
      }
      const container = child as { body?: MathNode[] }
      if (Array.isArray(container.body)) {
        walk(container.body)
      }
    }
  }
  walk(node.body)
  return found
}

export const MathFunction = makeClassCallable(_RawMathFunction)

type SingletonProviderMethod<P extends MathInputs, R> = R extends
  | Float
  | typeof Float
  | Integer
  | typeof Integer
  ? {
    toProvider: (
      ...args: ExpandInputs<P>
    ) => R extends Float | typeof Float
      ? FloatNumberProviderClass
      : IntegerNumberProviderClass
  }
  : unknown

export type MathFunction<P extends MathInputs, R> =
  MakeInstanceCallable<_RawMathFunction<P, R>> & NBTSerializable & SingletonProviderMethod<P, R>
