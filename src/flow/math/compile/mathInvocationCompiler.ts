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

function emitScalarResult(
  core: SandstoneCore,
  bridge: MathInvocationNode,
  fn: MathFunctionNode,
  resultDataPoint: DataPointClass<'storage'>,
  scoreTarget?: Score,
): void {
  const retNode = fn.body.find((n) => MathReturnNode.is(n))
  if (!MathReturnNode.is(retNode)) return
  const value = retNode.value
  if (!MathExpressionNode.is(value)) return

  const kind: MathKind = fn.outputs.kind === 'scalar' ? fn.outputs.value : 'float'

  if (LiteralNode.is(value)) {
    const literal = coerceLiteralToBlockKind(value, kind)
    if (scoreTarget) {
      scoreTarget.set(literal.value)
      return
    }
    const nbt = literal.kind === 'integer'
      ? new NBTInt(literal.value)
      : new NBTFloat(literal.value)
    core.pack.commands.data.modify(resultDataPoint).set.value(nbt as never)
    return
  }

  const providerName = buildProviderName(
    fn,
    `result_${bridge.callIdx}`,
    `${bridge.callIdx}_result`,
  )
  if (kind === 'integer') {
    if (scoreTarget) {
      storeIntegerInScore(core, scoreTarget, providerName)
    } else {
      core.pack.commands.data
        .modify(resultDataPoint)
        .set
        .compute
        .default()
        .integer(providerName)
    }
    fn.queueProvider({
      name: providerName,
      kind: 'integer',
      json: compileIntOperand(value),
    })
    return
  }
  core.pack.commands.data
    .modify(resultDataPoint)
    .set
    .compute
    .default()
    .float(providerName)
  fn.queueProvider({
    name: providerName,
    kind: 'float',
    json: compileFloatOperand(value),
  })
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

    const resultDataPoint = bridgeFn.getResultStorage(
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
        const fieldDp = bridgeFn.getResultStorageForField?.(fieldName, bridge.callIdx, bridge.useCallNamespace)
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
        const constantValue = bridgeFn.recordConstantResult?.[fieldName]
        if (constantValue !== undefined) {
          // Emit `set value` directly. The field's
          // declared kind picks the NBT primitive AND the value's
          // context: a float folded into an integer field truncates
          // toward zero, exactly like MC's `from_float`.
          if (fieldScoreTarget) {
            fieldScoreTarget.set(Math.trunc(constantValue))
            continue
          }
          const nbt = fieldKind === 'integer'
            ? new NBTInt(Math.trunc(constantValue))
            : new NBTFloat(Math.fround(constantValue))
          core.pack.commands.data.modify(fieldDp).set.value(nbt as never)
          continue
        }
        // Look up the field's returned expression.
        // The return record's entries are `MathExpressionNode` values
        // captured at `_.return({...})` time (each is the handle's
        // `node` snapshot). Compile each expression into its own
        // self-contained provider; no intermediate handle-storage
        // writes are needed because the expression carries everything
        // from the chain roots down.
        const fieldExpr = record[fieldName]
        if (MathExpressionNode.is(fieldExpr)) {
          if (StorageRefNode.is(fieldExpr)) {
            if (fieldScoreTarget) {
              fieldScoreTarget.set(fieldExpr.dataPoint)
            } else {
              core.pack.commands.data
                .modify(fieldDp)
                .set
                .from
                .storage(fieldExpr.dataPoint.currentTarget as never, fieldExpr.dataPoint.path as never)
            }
            continue
          }
          const providerName = buildProviderName(
            bridgeFn,
            `field_${fieldName}_${bridge.callIdx}`,
            `${bridge.callIdx}_${fieldName}`,
          )
          // Compiles to MC's `context_int_provider` and
          // is read through `compute default integer`.
          // The field's declared kind is the context the field is
          // written in — a field whose expression has the other kind
          // is bridged by MC's `from_int` / `from_float` provider.
          const fieldExpression = coerceToBlockKind(fieldExpr, fieldKind)
          if (fieldKind === 'integer') {
            if (fieldScoreTarget) {
              storeIntegerInScore(core, fieldScoreTarget, providerName)
            } else {
              core.pack.commands.data
                .modify(fieldDp)
                .set
                .compute
                .default()
                .integer(providerName)
            }
            bridgeFn.queueProvider({
              name: providerName,
              kind: 'integer',
              json: compileIntProvider(fieldExpression),
            })
            continue
          }
          core.pack.commands.data
            .modify(fieldDp)
            .set
            .compute
            .default()
            .float(providerName)
          bridgeFn.queueProvider({
            name: providerName,
            kind: 'float',
            json: compileFloatProvider(fieldExpression),
          })
          continue
        }
      }
    }

    core.mcfunctionStack.pop()
    host.exitContext()
  }

  for (const entry of content.providers.values()) {
    fn.queueProvider(entry)
  }
}
