import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { DataPointClass } from '../../../variables/Data'
import type { Score } from '../../../variables/Score'
import type { NamespacedString } from '../../../utils'
import { LiteralNode, StorageRefNode } from '../ast/nodes/leaves'
import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathKind } from '../ast/MathExpressionNode'
import { MathReturnNode } from '../ast/nodes/control'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { NBTFloat, NBTInt } from '../../../variables/nbt/NBTs'
import {
  buildSharedPlanContent,
  buildProviderName,
  coerceLiteralToBlockKind,
  coerceToBlockKind,
} from './multiStatementEmit'
import { compileBranchResult } from './branchCompiler'
import { registerProvider } from './providerRegistration'
import type { JsonContextFloatProvider } from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type { JsonContextIntProvider } from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import {
  compileFloatOperand,
  compileFloatProvider,
  compileIntOperand,
  compileIntProvider,
} from './mathProviderCompiler'
import { runDefaultMathVisitors } from '../visitors'
import type { BridgeGroup } from './groupBridges'
import type { MathInvocationNode } from './MathInvocationNode'

export function registerQueuedProviders(core: SandstoneCore): void {
  for (const fn of core.mathFunctions) {
    if (fn.providersToRegister.length === 0) continue
    for (const entry of fn.providersToRegister) {
      registerProvider(core, entry.kind, entry.name, entry.json)
    }
    fn.providersToRegister = []
  }
}

/**
 * Land an integer math result straight in a score:
 * `execute store result score <holder> <objective> run compute default integer <provider>`.
 * Used when the caller asked for `.score(target)` on the output handle.
 */
function storeIntegerInScore(core: SandstoneCore, score: Score, providerName: NamespacedString): void {
  core.pack.commands.execute.store.result(score).run.compute.default.integer(providerName)
}

/**
 * Emit one inlined math output (a scalar result or a record field) to its destination.
 *
 * Prefers, in order: a folded constant (`set value`), a literal (`set value`), a top-level storage
 * reference (`set from`), otherwise a single self-contained provider (`set compute`). This is the
 * shared body of both the scalar and record-field emission, so the constant / storage / provider
 * handling and its optimizations live in exactly one place.
 */
function emitInlinedOutput(
  core: SandstoneCore,
  fn: MathFunctionNode,
  opts: {
    kind: MathKind
    expression?: MathExpressionNode
    constantNumber?: number
    providerName: NamespacedString
    resultDataPoint: DataPointClass<'storage'>
    scoreTarget?: Score
  },
): void {
  const { kind, expression, constantNumber, providerName, resultDataPoint, scoreTarget } = opts

  const writeConstant = (v: number) => {
    if (scoreTarget) {
      scoreTarget.set(Math.trunc(v))
      return
    }
    const nbt = kind === 'integer' ? new NBTInt(Math.trunc(v)) : new NBTFloat(Math.fround(v))
    core.pack.commands.data.modify(resultDataPoint).set.value(nbt as never)
  }

  if (constantNumber !== undefined) {
    writeConstant(constantNumber)
    return
  }
  if (!expression) return
  if (LiteralNode.is(expression)) {
    writeConstant(expression.value)
    return
  }
  if (StorageRefNode.is(expression)) {
    if (scoreTarget) {
      scoreTarget.set(expression.dataPoint)
    } else {
      core.pack.commands.data.modify(resultDataPoint).set.from.storage(
        expression.dataPoint.currentTarget as never,
        expression.dataPoint.path as never,
      )
    }
    return
  }

  const coerced = coerceToBlockKind(expression, kind)
  if (kind === 'integer') {
    if (scoreTarget) {
      storeIntegerInScore(core, scoreTarget, providerName)
    } else {
      core.pack.commands.data.modify(resultDataPoint).set.compute.default().integer(providerName)
    }
    fn.queueProvider({ name: providerName, kind: 'integer', json: compileIntProvider(coerced) })
    return
  }
  core.pack.commands.data.modify(resultDataPoint).set.compute.default().float(providerName)
  fn.queueProvider({ name: providerName, kind: 'float', json: compileFloatProvider(coerced) })
}

/**
 * The expression a scalar block's result is compiled from, matching `_toProvider`:
 * the folded constant if the whole chain folded, else the returned handle's final chain update
 * (which, after `MathLoopUnrollVisitor`, already carries any unrolled loop), else the `return`
 * statement's captured value.
 */
function finalScalarExpression(fn: MathFunctionNode): MathExpressionNode | undefined {
  if (fn.constantResult) return fn.constantResult
  const chain = fn.analyses.get('chain') as { updates: Array<{ handleName: string, expression: MathExpressionNode }> } | undefined
  const returnHandle = fn.returnHandleNameResult
  if (chain && returnHandle !== null) {
    // The LAST update for the handle is its final value — earlier ones are superseded
    // (this is what lets an unrolled loop's final iteration win).
    let latest: MathExpressionNode | undefined
    for (const update of chain.updates) {
      if (update.handleName === returnHandle) latest = update.expression
    }
    if (latest) return latest
  }
  const retNode = fn.body.find((n) => MathReturnNode.is(n))
  if (MathReturnNode.is(retNode) && MathExpressionNode.is(retNode.value)) return retNode.value
  return undefined
}

function emitScalarResult(
  core: SandstoneCore,
  bridge: MathInvocationNode,
  fn: MathFunctionNode,
  resultDataPoint: DataPointClass<'storage'>,
  scoreTarget?: Score,
): boolean {
  const expression = finalScalarExpression(fn)
  if (expression === undefined) return false

  const kind: MathKind = fn.outputs.kind === 'scalar' ? fn.outputs.value : 'float'

  emitInlinedOutput(core, fn, {
    kind,
    expression,
    providerName: buildProviderName(fn, `result_${bridge.callIdx}`, `${bridge.callIdx}_result`),
    resultDataPoint,
    scoreTarget,
  })
  return true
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

  const content = buildSharedPlanContent(core, fn, {
    callIdx: primary.callIdx,
    useCallNamespace: primary.useCallNamespace,
    sharedInputs: useSharedInputAddress ? primary.inputs : [],
    inputShapeKey: group.key,
  })

  for (const bridge of group.bridges) {
    if (bridge.mathFunction === fn) continue
    runDefaultMathVisitors(bridge.mathFunction)
  }

  for (const bridge of group.bridges) {
    const host = bridge.hostFunction
    const bridgeFn = bridge.mathFunction
    const isPrimaryFn = bridgeFn === fn

    // `.data(target)` redirects the result straight into the caller's storage path, so the
    // scalar emission below writes it there instead of the block's default result storage.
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

    // When the caller used `.score(target)` on the output handle, the
    // result goes straight into that score; every other command is
    // unchanged.
    const scoreTarget = bridge.scoreTarget

    if (bridgeFn.outputs?.kind !== 'record' && isPrimaryFn) {
      for (const cmd of content.commands) {
        const dataPoint: DataPointClass<'storage'> = cmd.isFinalFold
          ? resultDataPoint
          : content.handleStorageByHandle.get(cmd.handleName)!
        if (cmd.isConstant && LiteralNode.is(cmd.isConstant)) {
          const nbt = cmd.isConstant.kind === 'integer'
            ? new NBTInt(cmd.isConstant.value)
            : new NBTFloat(cmd.isConstant.value)
          if (scoreTarget && cmd.isFinalFold) {
            scoreTarget.set(cmd.isConstant.value)
            continue
          }
          core.pack.commands.data.modify(dataPoint).set.value(nbt)
          continue
        }
        if (cmd.kind === 'integer') {
          if (scoreTarget && cmd.isFinalFold) {
            storeIntegerInScore(core, scoreTarget, cmd.providerName)
            continue
          }
          core.pack.commands.data
            .modify(dataPoint)
            .set
            .compute
            .default()
            .integer(cmd.providerName)
          continue
        }
        core.pack.commands.data
          .modify(dataPoint)
          .set
          .compute
          .default()
          .float(cmd.providerName)
      }

      // The block's control flow: the branch structure IS the result.
      // It's one provider (`conditional` / `number_dispatcher`) that
      // MC evaluates lazily, written to the result storage after the
      // straight-line updates have run.
      if (content.resultProvider) {
        const branchProvider = content.resultProvider
        if (branchProvider.kind === 'integer') {
          if (scoreTarget) {
            storeIntegerInScore(core, scoreTarget, branchProvider.name)
          } else {
            core.pack.commands.data
              .modify(resultDataPoint)
              .set
              .compute
              .default()
              .integer(branchProvider.name)
          }
        } else {
          core.pack.commands.data
            .modify(resultDataPoint)
            .set
            .compute
            .default()
            .float(branchProvider.name)
        }
      }

      // Final-return fold: if the last op already wrote to THIS
      // bridge's result storage, skip the trailing `set from`. The
      // shared plan doesn't know the per-bridge resultDataPoint, so
      // we infer folding from the plan's `commands` instead: if the
      // last command is `isFinalFold`, the math result is already at
      // `resultDataPoint` and no copy is needed.
      const lastCmd = content.commands[content.commands.length - 1]
      const hasTrailingCopy = Boolean(
        content.returnHandleName && lastCmd && !lastCmd.isFinalFold,
      )
      if (hasTrailingCopy) {
        // No folding in the shared plan for this group — emit a
        // trailing `set from <lastHandleStorage> → <bridgeResultStorage>`.
        // Source is the last handle's storage (the chain's terminal
        // intermediate), target is THIS bridge's resultDataPoint.
        const lastHandleDp = content.handleStorageByHandle.get(lastCmd.handleName)!
        if (scoreTarget) {
          scoreTarget.set(lastHandleDp)
        } else {
          core.pack.commands.data
            .modify(resultDataPoint)
            .set
            .from
            .storage(lastHandleDp.currentTarget as any, lastHandleDp.path as any)
        }
      }

      // The block returned a value the chain analysis never turned into
      // an update (no chain was mutated), and there is no branch to fold.
      // Emit the returned expression itself.
      const resultWritten = content.resultProvider !== undefined
        || content.commands.some((cmd) => cmd.isFinalFold)
        || hasTrailingCopy
      if (!resultWritten) {
        emitScalarResult(core, bridge, bridgeFn, resultDataPoint, scoreTarget)
      }
    } else if (bridgeFn.outputs?.kind !== 'record') {
      // Non-primary-fn bridge: the shared content describes the
      // primary's handle storages, not this bridge's. Emit the
      // bridge's own const_result command instead. The only thing
      // the shared plan would have produced for a constant-return
      // bridge. For non-constant returns of a non-primary fn the
      // shared plan is structurally unable to describe them; future
      // multi-fn plan synthesis would handle that case.
      const bridgeConst = bridgeFn.constantResult
      if (bridgeConst && LiteralNode.is(bridgeConst)) {
        if (scoreTarget) {
          scoreTarget.set(bridgeConst.value)
        } else {
          const nbt = bridgeConst.kind === 'integer'
            ? new NBTInt(bridgeConst.value)
            : new NBTFloat(bridgeConst.value)
          core.pack.commands.data
            .modify(resultDataPoint)
            .set
            .value(nbt)
        }
      } else {
        // The returned expression is the result.
        emitScalarResult(core, bridge, bridgeFn, resultDataPoint, scoreTarget)
      }
    }

    // Record-output per-field handling: for each field, emit the
    // command that lands the field's returned expression at the
    // field's result path. The MathReturnNode captured at
    // `_.return({ x, y, ... })` time holds a record of
    // `{ fieldName: MathExpressionNode }`. Each entry IS the
    // expression to write. `recordConstantResult` carries the
    // folded-to-literal path (e.g. y = multiply(2, 4) → 8d, emitted
    // as `set value 8d`); non-folded values run through
    // `compileMathExpressionToProvider` and emit `set compute`.
    if (bridgeFn.outputs?.kind === 'record') {
      const outputs = bridgeFn.outputs as {
        kind: 'record'
        fields: Record<string, 'float' | 'integer'>
      }
      // Pull the MathReturnNode's record value (the actual returned
      // expressions per field). `body[0]` is the trailing return
      // statement; for record schemas its value is a plain object
      // whose keys are the field names.
      const retNode = bridgeFn.body[0]
      const record = MathReturnNode.is(retNode)
        && retNode.value
        && typeof retNode.value === 'object'
        && !Array.isArray(retNode.value)
        ? retNode.value as Record<string, unknown>
        : {}
      for (const [fieldName, fieldKind] of Object.entries(outputs.fields)) {
        // `.data(target)` on a field handle redirects that field's result straight into the
        // caller's storage path instead of the block's per-field result storage.
        const fieldDp = bridge.fieldDataTargets.get(fieldName)
          ?? bridgeFn.getResultStorageForField?.(fieldName, bridge.callIdx, bridge.useCallNamespace)
          ?? core.pack.DataVariable(
            undefined,
            `math_${bridgeFn.resourceName ?? '0'}_${fieldName}${bridge.useCallNamespace ? `_${bridge.callIdx}` : ''}`,
          )
        // When the caller used `.score(target)` on this field's handle,
        // the field's result goes straight into that score.
        const fieldScoreTarget = bridge.fieldScoreTargets.get(fieldName)
        // A BRANCH in a record block: the branch structure IS the
        // field's value. One provider per field, each picking its
        // own expression out of the branch's returned record.
        const branchProvider = compileBranchResult(bridgeFn, fieldKind, fieldName)
        if (branchProvider) {
          const branchName = buildProviderName(
            bridgeFn,
            `field_${fieldName}_${bridge.callIdx}`,
            `${bridge.callIdx}_${fieldName}`,
          )
          if (fieldKind === 'integer') {
            if (fieldScoreTarget) {
              storeIntegerInScore(core, fieldScoreTarget, branchName)
            } else {
              core.pack.commands.data
                .modify(fieldDp)
                .set
                .compute
                .default()
                .integer(branchName)
            }
            bridgeFn.queueProvider({
              name: branchName,
              kind: 'integer',
              json: branchProvider as JsonContextIntProvider,
            })
            continue
          }
          core.pack.commands.data
            .modify(fieldDp)
            .set
            .compute
            .default()
            .float(branchName)
          bridgeFn.queueProvider({
            name: branchName,
            kind: 'float',
            json: branchProvider as JsonContextFloatProvider,
          })
          continue
        }
        const fieldExpr = record[fieldName]
        emitInlinedOutput(core, bridgeFn, {
          kind: fieldKind,
          expression: MathExpressionNode.is(fieldExpr) ? fieldExpr : undefined,
          constantNumber: bridgeFn.recordConstantResult?.[fieldName],
          providerName: buildProviderName(
            bridgeFn,
            `field_${fieldName}_${bridge.callIdx}`,
            `${bridge.callIdx}_${fieldName}`,
          ),
          resultDataPoint: fieldDp,
          scoreTarget: fieldScoreTarget,
        })
      }
    }

    core.mcfunctionStack.pop()
    host.exitContext()
  }

  for (const entry of content.providers.values()) {
    fn.queueProvider(entry)
  }
}
