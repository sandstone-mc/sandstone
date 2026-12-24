import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathPlan } from './mathPlan'
import { applySharedInputs, planMathFunction } from './mathPlan'
import { emitRecordPlan, emitScalarPlan, type FieldEmitTarget } from './mathEmit'
import { registerProvider } from './providerSplitter'
import { runDefaultMathVisitors } from '../visitors'
import type { BridgeGroup } from './groupBridges'
import type { MathInvocationNode } from './MathInvocationNode'

function cachedPlan(
  fn: MathFunctionNode,
  shapeKey: string,
  bridge: MathInvocationNode,
  sharesInputs: boolean,
): MathPlan {
  const cached = fn.plans.get(shapeKey)
  if (cached) return cached

  if (sharesInputs) applySharedInputs(fn, bridge.inputs)
  runDefaultMathVisitors(fn)
  const plan = planMathFunction(fn, shapeKey)
  fn.plans.set(shapeKey, plan)
  return plan
}

export function registerQueuedProviders(core: SandstoneCore): void {
  for (const fn of core.mathFunctions) {
    if (fn.providersToRegister.size === 0) continue
    for (const entry of fn.providersToRegister.values()) {
      registerProvider(core, entry.kind, entry.name, entry.json)
    }
    fn.providersToRegister.clear()
  }
}

/**
 * Compile one input-shape group of math invocation bridges.
 *
 * Every `MathFunctionNode` in the group gets a full plan, and every function
 * that is shared across invocations reads its inputs from its own shared
 * input data points rather than another invocation's caller data points.
 */
export function compileMathInvocationGroup(
  core: SandstoneCore,
  group: BridgeGroup,
): void {
  if (group.bridges.length === 0) return

  // A function is shared if the group has multiple bridges or the same AST is
  // used by bridges in other groups too. Shared ASTs get their own input
  // storage addresses so no invocation's caller data points leak into the AST.
  const sharesInputs = (fn: MathFunctionNode): boolean =>
    fn.inputs.length > 0 && (fn.bridgeCount > 1 || group.bridges.length >= 2)

  const representative = new Map<MathFunctionNode, MathInvocationNode>()
  for (const bridge of group.bridges) {
    if (!representative.has(bridge.mathFunction)) {
      representative.set(bridge.mathFunction, bridge)
    }
  }

  const plans = new Map<MathFunctionNode, MathPlan>()
  for (const [fn, bridge] of representative) {
    plans.set(fn, cachedPlan(fn, group.key, bridge, sharesInputs(fn)))
  }

  for (const bridge of group.bridges) {
    const host = bridge.hostFunction
    const bridgeFn = bridge.mathFunction

    // `.data(target)` redirects the result straight into the caller's storage path.
    const resultDataPoint = bridge.dataTarget ?? bridgeFn.getResultStorage(
      bridge.callIdx,
      bridge.useCallNamespace,
    )

    host.enterContext(bridge, false)
    core.mcfunctionStack.push(host)

    if (sharesInputs(bridgeFn)) {
      for (const slot of bridge.inputs) {
        if (slot.kind === 'storage') {
          core.pack.commands.data
            .modify(slot.sharedDp)
            .set
            .from
            .storage(
              slot.callerDp.currentTarget as any,
              slot.callerDp.path as any,
            )
          continue
        }
        slot.sharedScore.set(slot.callerScore)
      }
    }

    const scoreTarget = bridge.scoreTarget
    const plan = plans.get(bridgeFn)!

    if (bridgeFn.outputs?.kind !== 'record') {
      emitScalarPlan(core, bridgeFn, plan, resultDataPoint, scoreTarget)
    } else {
      const outputs = bridgeFn.outputs as {
        kind: 'record'
        fields: Record<string, unknown>
      }
      const targets: Record<string, FieldEmitTarget> = {}
      for (const fieldName of Object.keys(outputs.fields)) {
        const dataPoint = bridge.fieldDataTargets.get(fieldName)
          ?? bridgeFn.getResultStorageForField(
            fieldName,
            bridge.callIdx,
            bridge.useCallNamespace,
          )
        targets[fieldName] = {
          dataPoint,
          scoreTarget: bridge.fieldScoreTargets.get(fieldName),
        }
      }
      emitRecordPlan(core, bridgeFn, plan, targets)
    }

    core.mcfunctionStack.pop()
    host.exitContext()
  }
}
