import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { DataPointClass } from '../../../variables/Data'
import type { MCFunctionNode } from 'sandstone/core'
import type { MathKind } from './MathExpressionNode'
import type { MathFunctionNode } from './MathFunctionNode'
import { Float, Integer, _RawFloatHandle, _RawIntegerHandle } from './handles'
import { MathNode } from './MathNode'
import { ScoreboardRefNode, StorageRefNode } from './nodes/leaves'
import type { MathInputBinding } from '../input'
import {
  MathInvocationNode as MathInvocationBridgeNode,
  type SharedInputSlot,
} from '../compile/MathInvocationNode'
import type { MathSchemaValue } from '../schema'

export interface InvocationRegistration {
  bridge: MathInvocationBridgeNode,
  callIdx: number,
  useCallNamespace: boolean,
}

export class MathFunctionInvocationState {
  private invocationCount = 0

  register(
    core: SandstoneCore,
    node: MathFunctionNode,
    binding: MathInputBinding,
    currentFn: MCFunctionNode,
  ): InvocationRegistration {
    const callIdx = this.invocationCount
    const slots: SharedInputSlot[] = []
    binding.handles.forEach((handle, i) => {
      const startNode = handle.startNode
      if (StorageRefNode.is(startNode)) {
        const callerDp = startNode.dataPoint as DataPointClass<'storage'>
        slots.push({
          position: i,
          kind: 'storage',
          callerDp,
          sharedDp: node.getSharedInputStorage(i),
        })
        return
      }
      if (ScoreboardRefNode.is(startNode)) {
        slots.push({
          position: i,
          kind: 'score',
          callerScore: startNode.score,
          sharedScore: node.getSharedInputScore(i),
        })
      }
    })
    const useCallNamespace = callIdx > 0
    this.invocationCount++
    node.bridgeCount++

    const bridge = new MathInvocationBridgeNode(core, node, currentFn)
    bridge.callIdx = callIdx
    bridge.useCallNamespace = useCallNamespace
    bridge.inputs = slots
    bridge.inputShapeKey = binding.shapeKey
    return { bridge, callIdx, useCallNamespace }
  }
}

function buildDeferredResult<R>(
  core: SandstoneCore,
  outputs: R,
  node: MathFunctionNode,
  callIdx: number,
  useCallNamespace: boolean,
  bridge: MathInvocationBridgeNode,
): MathSchemaValue<R> {
  if (outputs === Float) {
    const dp = node.getResultStorage(callIdx, useCallNamespace)
    const ref = new StorageRefNode(core, dp, 'float')
    const handle = new _RawFloatHandle(ref)
    handle._isOutput = true
    handle._invocation = bridge
    return handle as unknown as MathSchemaValue<R>
  }
  if (outputs === Integer) {
    const dp = node.getResultStorage(callIdx, useCallNamespace)
    const ref = new StorageRefNode(core, dp, 'integer')
    const handle = new _RawIntegerHandle(ref)
    handle._isOutput = true
    handle._invocation = bridge
    return handle as unknown as MathSchemaValue<R>
  }

  const result: Record<string, _RawFloatHandle | _RawIntegerHandle> = {}
  for (const [k, v] of Object.entries(outputs as Record<string, typeof _RawFloatHandle | typeof _RawIntegerHandle>)) {
    const kind: MathKind = v === _RawFloatHandle ? 'float' : 'integer'
    const dp = node.getResultStorageForField(k, callIdx, useCallNamespace)
    const ref = new StorageRefNode(core, dp, kind)
    const handle = kind === 'float' ? new _RawFloatHandle(ref) : new _RawIntegerHandle(ref)
    handle._isOutput = true
    handle._invocation = bridge
    handle._outputField = k
    node.frame.adoptFront(ref)
    result[k] = handle
  }
  return result as unknown as MathSchemaValue<R>
}

/** Each output gets a handle wrapping a `StorageRefNode` pointing at its result storage. */
export function makeDeferredResult<R>(
  core: SandstoneCore,
  outputs: R,
  node: MathFunctionNode,
  callIdx: number,
  useCallNamespace: boolean,
  bridge: MathInvocationBridgeNode,
): MathSchemaValue<R> {
  return MathNode.withFrame(
    node.frame,
    () => buildDeferredResult(core, outputs, node, callIdx, useCallNamespace, bridge),
    { record: false },
  )
}
