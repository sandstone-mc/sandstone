import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { DataPointClass } from '../../../variables/Data'
import type { Score } from '../../../variables/Score'
import type { NamespacedString } from '../../../utils'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { NBTFloat, NBTInt } from '../../../variables/nbt/NBTs'
import type { MathPlan, MathPlanWrite } from './mathPlan'

function storeIntegerInScore(core: SandstoneCore, score: Score, providerName: NamespacedString): void {
  core.pack.commands.execute.store.result(score).run.compute.default.integer(providerName)
}

function emitWrite(
  core: SandstoneCore,
  write: MathPlanWrite,
  dataPoint: DataPointClass<'storage'>,
  scoreTarget: Score | undefined,
): void {
  if (write.type === 'constant') {
    if (scoreTarget) {
      scoreTarget.set(write.value)
      return
    }
    const nbt = write.valueKind === 'integer'
      ? new NBTInt(write.value)
      : new NBTFloat(write.value)
    core.pack.commands.data.modify(dataPoint).set.value(nbt as never)
    return
  }

  if (write.type === 'copy') {
    if (scoreTarget) {
      scoreTarget.set(write.source)
      return
    }
    core.pack.commands.data.modify(dataPoint).set.from.storage(
      write.source.currentTarget as never,
      write.source.path as never,
    )
    return
  }

  if (write.valueKind === 'integer') {
    if (scoreTarget) {
      storeIntegerInScore(core, scoreTarget, write.providerName)
      return
    }
    core.pack.commands.data
      .modify(dataPoint)
      .set
      .compute
      .default()
      .integer(write.providerName)
    return
  }
  core.pack.commands.data
    .modify(dataPoint)
    .set
    .compute
    .default()
    .float(write.providerName)
}

function queueProviders(fn: MathFunctionNode, plan: MathPlan): void {
  for (const entry of plan.providers.values()) {
    fn.queueProvider(entry)
  }
}

/** Translate a scalar plan into commands / provider resources. */
export function emitScalarPlan(
  core: SandstoneCore,
  fn: MathFunctionNode,
  plan: MathPlan,
  resultDataPoint: DataPointClass<'storage'>,
  scoreTarget?: Score,
): void {
  for (const write of plan.writes) {
    const dataPoint = write.target === 'result' ? resultDataPoint : write.target
    const writeScoreTarget = write.target === 'result' ? scoreTarget : undefined
    emitWrite(core, write, dataPoint, writeScoreTarget)
  }
  queueProviders(fn, plan)
}

export interface FieldEmitTarget {
  dataPoint: DataPointClass<'storage'>
  scoreTarget?: Score
}

/** Translate a record plan into per-field commands / provider resources. */
export function emitRecordPlan(
  core: SandstoneCore,
  fn: MathFunctionNode,
  plan: MathPlan,
  targets: Record<string, FieldEmitTarget>,
): void {
  if (plan.fields) {
    for (const [fieldName, write] of Object.entries(plan.fields)) {
      const target = targets[fieldName]
      if (!target) continue
      const dataPoint = write.target === 'result' ? target.dataPoint : write.target
      const writeScoreTarget = write.target === 'result' ? target.scoreTarget : undefined
      emitWrite(core, write, dataPoint, writeScoreTarget)
    }
  }
  queueProviders(fn, plan)
}
