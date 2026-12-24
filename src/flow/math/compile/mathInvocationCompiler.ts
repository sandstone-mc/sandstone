import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathPlan } from './mathPlan'
import { applySharedInputs, planMathFunction, planScalarFallback } from './mathPlan'
import { emitRecordPlan, emitScalarPlan, type FieldEmitTarget } from './mathEmit'
import { registerProvider } from './providerSplitter'
import { runDefaultMathVisitors } from '../visitors'
import type { BridgeGroup } from './groupBridges'

export function registerQueuedProviders(core: SandstoneCore): void {
  for (const fn of core.mathFunctions) {
    if (fn.providersToRegister.size === 0) continue
    for (const entry of fn.providersToRegister.values()) {
      registerProvider(core, entry.kind, entry.name, entry.json)
    }
    fn.providersToRegister.clear()
  }
}

export function compileMathInvocationGroup(
  core: SandstoneCore,
  group: BridgeGroup,
): void {
  if (group.bridges.length === 0) return
  const primary = group.bridges[0]
  const fn = primary.mathFunction

  const useSharedInputAddress =
    group.bridges.length >= 2 && primary.inputs.length > 0
  if (useSharedInputAddress) {
    applySharedInputs(fn, primary.inputs)
  }

  const prepared = new Set<MathFunctionNode>()
  const prepare = (target: MathFunctionNode): void => {
    if (prepared.has(target)) return
    runDefaultMathVisitors(target)
    prepared.add(target)
  }

  prepare(fn)
  const primaryPlan = planMathFunction(fn, group.key)
  for (const bridge of group.bridges) {
    if (bridge.mathFunction !== fn) prepare(bridge.mathFunction)
  }

  const recordPlans = new Map<MathFunctionNode, MathPlan>([[fn, primaryPlan]])
  const fallbackPlans = new Map<MathFunctionNode, MathPlan>()

  const plannedRecord = (target: MathFunctionNode): MathPlan => {
    let plan = recordPlans.get(target)
    if (!plan) {
      prepare(target)
      plan = planMathFunction(target, group.key)
      recordPlans.set(target, plan)
    }
    return plan
  }

  const fallbackPlan = (target: MathFunctionNode): MathPlan => {
    let plan = fallbackPlans.get(target)
    if (!plan) {
      prepare(target)
      plan = planScalarFallback(target, group.key)
      fallbackPlans.set(target, plan)
    }
    return plan
  }

  for (const bridge of group.bridges) {
    const host = bridge.hostFunction
    const bridgeFn = bridge.mathFunction
    const isPrimaryFn = bridgeFn === fn

    // `.data(target)` redirects the result straight into the caller's storage path.
    const resultDataPoint = bridge.dataTarget ?? bridgeFn.getResultStorage(
      bridge.callIdx,
      bridge.useCallNamespace,
    )

    host.enterContext(bridge, false)
    core.mcfunctionStack.push(host)

    if (useSharedInputAddress) {
      for (const slot of bridge.inputs) {
        if (slot.kind !== 'storage') continue
        core.pack.commands.data
          .modify(slot.sharedDp)
          .set
          .from
          .storage(
            slot.callerDp.currentTarget as any,
            slot.callerDp.path as any,
          )
      }
    }

    const scoreTarget = bridge.scoreTarget

    if (bridgeFn.outputs?.kind !== 'record') {
      const plan = isPrimaryFn ? primaryPlan : fallbackPlan(bridgeFn)
      emitScalarPlan(core, bridgeFn, plan, resultDataPoint, scoreTarget)
    } else {
      const plan = plannedRecord(bridgeFn)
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
