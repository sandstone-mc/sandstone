import type {
  JsonContextFloatProvider,
} from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type {
  JsonContextIntProvider,
} from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import type { MathKind } from '../ast/MathExpressionNode'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathNode } from '../ast/MathNode'
import { ConversionNode } from '../ast/nodes/conversion'
import { LiteralNode } from '../ast/nodes/leaves'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import {
  MathElseIfNode,
  MathElseNode,
  MathFlowClauseNode,
  MathIfNode,
  MathReturnNode,
  MathSwitchNode,
} from '../ast/nodes/control'
import { compileCondition } from './conditionCompiler'
import { compileFloatProvider, compileIntProvider, MathProviderJson } from './mathProviderCompiler'
import { NBTPrimitive } from '../../../variables/nbt/NBTs'
import type { MathCaseValue } from '../ast/nodes/control'

/**
 * A full branch path that reaches no valuable statement, causes a compile error.
 */
const NO_VALUE = Symbol('math-no-value')

type Continuation = MathProviderJson | typeof NO_VALUE

interface BranchBody {
  body: MathNode[]
  sandstoneCore: SandstoneCore
}

type BranchStructure = MathIfNode | MathSwitchNode

function compileValue(
  value: MathExpressionNode,
  kind: MathKind,
): MathProviderJson {
  const coerced = value.kind === kind
    ? value
    : new ConversionNode(value.sandstoneCore, value, kind)
  return kind === 'integer'
    ? compileIntProvider(coerced)
    : compileFloatProvider(coerced)
}

export function findBranches(fn: MathFunctionNode): BranchStructure[] {
  const branches: BranchStructure[] = []
  for (const node of fn.body) {
    if (MathIfNode.is(node)) branches.push(node)
    else if (MathSwitchNode.is(node)) branches.push(node)
  }
  return branches
}

/**
 * Returns `undefined` when the function has no branch structure.
 */
export function compileBranchResult(
  fn: MathFunctionNode,
  kind: MathKind,
  field?: string,
): MathProviderJson | undefined {
  const branches = findBranches(fn)
  if (branches.length === 0) return undefined

  let result: Continuation = NO_VALUE
  for (let i = branches.length - 1; i >= 0; i--) {
    result = compileStructure(branches[i], kind, result, field)
  }
  return result as MathProviderJson
}

function compileStructure(
  structure: BranchStructure,
  kind: MathKind,
  continuation: Continuation,
  field?: string,
): Continuation {
  return MathIfNode.is(structure)
    ? compileIfChain(structure, kind, continuation, field)
    : compileSwitch(structure, kind, continuation, field)
}

export function compileIfChain(
  head: MathIfNode,
  kind: MathKind,
  continuation: Continuation,
  field?: string,
): Continuation {
  // The chain: the head, its `elseIf`s, and the optional `else`.
  const conditionalClauses: Array<MathIfNode | MathElseIfNode> = [head]
  let elseClause: MathElseNode | undefined
  let cursor: MathFlowClauseNode | undefined = head
  while (cursor?.nextFlowNode) {
    const next: MathFlowClauseNode = cursor.nextFlowNode
    if (MathElseNode.is(next)) {
      elseClause = next
      break
    }
    conditionalClauses.push(next as MathElseIfNode)
    cursor = next
  }

  // Resolve statically-known conditions:
  //   - a clause whose condition is always FALSE never matches — it's
  //     skipped, and the chain continues with the next clause.
  //   - a clause whose condition is always TRUE always matches — the
  //     rest of the chain (and the `else`) is dead code.
  const liveClauses: Array<MathIfNode | MathElseIfNode> = []
  let alwaysTaken = false
  for (const clause of conditionalClauses) {
    const condValue = clause.condition.evaluateConstant()
    if (condValue === false) continue
    liveClauses.push(clause)
    if (condValue === true) {
      alwaysTaken = true
      break
    }
  }

  // The chain's FALSE path: the `else` clause's value, or — for a
  // chain without an `else` (or with an always-taken clause) — the
  // continuation (whatever follows the chain in the block).
  let result: Continuation = continuation
  if (elseClause && !alwaysTaken) {
    const elseValue = clauseValue(elseClause, kind, continuation, field)
    if (elseValue !== undefined) result = elseValue
  }

  // The chain's false path must have a value. An always-taken clause
  // makes the false path statically unreachable, so it doesn't need
  // one.
  if (!alwaysTaken && result === NO_VALUE) {
    throw new Error(
      'Math: the `if` chain in math block '
      + `'${head.parentMathFunction.resourceName ?? 'unknown'}' leaves a path `
      + 'with no value — a condition that does not hold reaches the end of '
      + 'the math block, and the end of the block is not a value. Every '
      + 'path must produce one: add an `else` (or a final `elseIf`) that '
      + 'returns a value.',
    )
  }

  // Build the nested conditionals from the tail backwards: each
  // clause's false path is the rest of the chain.
  for (let i = liveClauses.length - 1; i >= 0; i--) {
    const clause = liveClauses[i]
    const value = clauseValue(clause, kind, result, field)
    // A clause with neither a return nor a nested branch contributes
    // nothing — its body doesn't affect the result, so the condition
    // is dropped and the flow continues as if it weren't there.
    if (value === undefined) continue
    // An always-taken clause needs no predicate — its value IS the
    // chain's value.
    if (clause.condition.evaluateConstant() === true) {
      result = value
      continue
    }
    const condition = compileCondition(clause.condition)
    result = kind === 'integer'
      ? {
        type: 'conditional',
        condition,
        on_true: value as JsonContextIntProvider,
        on_false: result as JsonContextIntProvider,
      }
      : {
        type: 'conditional',
        condition,
        on_true: value as JsonContextFloatProvider,
        on_false: result as JsonContextFloatProvider,
      }
  }

  // The chain ended up with no value at all — every clause
  // contributed nothing, so the block produces nothing.
  if (result === NO_VALUE) {
    throw new Error(
      'Math: the `if` chain in math block '
      + `'${head.parentMathFunction.resourceName ?? 'unknown'}' leaves a path `
      + 'with no value — a condition that does not hold reaches the end of '
      + 'the math block, and the end of the block is not a value. Every '
      + 'path must produce one: add an `else` (or a final `elseIf`) that '
      + 'returns a value.',
    )
  }
  return result
}

/**
 * Compile a `switch` / `case` into a `number_dispatcher`.
 *
 * MC tests the cases in order and uses the first that passes.
 */
export function compileSwitch(
  node: MathSwitchNode,
  kind: MathKind,
  continuation: Continuation,
  field?: string,
) {
  // The dispatch value is a handle (or an expression) — the provider
  // needs the expression it wraps.
  const dispatch = (node.dispatchValue as { node?: MathExpressionNode }).node
    ?? (node.dispatchValue as MathExpressionNode)
  const dispatchProvider = kind === 'integer'
    ? compileIntProvider(dispatch)
    : compileFloatProvider(dispatch)

  // The dispatcher's DEFAULT — the value of a dispatch that matches
  // no case. The default case supplies it; without one, whatever
  // follows the switch does — and if nothing does, the switch leaves
  // a path with no value.
  const defaultValue = node.defaultCase
    ? clauseValue(node.defaultCase, kind, continuation, field)
    : undefined
  const defaultProvider: Continuation = defaultValue ?? continuation
  if (defaultProvider === NO_VALUE) {
    throw new Error(
      'Math: the `switch` leaves a path with no value — a dispatch that '
      + 'matches no case reaches the end of the math block, and the end '
      + 'of the block is not a value. Every path must produce one: add a '
      + '`default` case that returns a value.',
    )
  }

  // TODO: Types
  const cases: Array<{ condition: unknown, value: unknown }> = []

  for (const staticCase of node.staticCases) {
    // A case that contributes nothing falls back to the default — the
    // dispatch matched it, so the default IS its value.
    const value = clauseValue(staticCase, kind, defaultProvider, field) ?? defaultProvider
    const bound = compileCaseBound(staticCase.caseValue, kind)
    cases.push({
      condition: kind === 'integer'
        ? {
          type: 'minecraft:int_value_check',
          value: dispatchProvider,
          test: { min: bound, max: bound },
        }
        : {
          type: 'minecraft:float_value_check',
          value: dispatchProvider,
          test: { min: bound, max: bound },
        },
      value,
    })
  }

  for (const conditionCase of node.conditionCases) {
    const condition = conditionCase.conditionCallback(
      node.dispatchValue as never,
    )
    const value = clauseValue(conditionCase, kind, defaultProvider, field) ?? defaultProvider
    cases.push({ condition: compileCondition(condition), value })
  }

  const dispatcher = {
    type: 'number_dispatcher' as const,
    cases,
    default: defaultProvider,
  }

  return dispatcher as unknown as Continuation
}

/**
 * The value a branch contributes or `undefined` when the branch contributes nothing.
 *
 * A branch contributes:
 *
 *   - its `_.return(...)` value, when it has one. The branch is
 *     TERMINAL: the flow after it isn't evaluated.
 *   - the value of a nested branch structure, when it contains one.
 *     The nested structure's own false path continues past the
 *     enclosing branch, into `continuation`.
 *   - nothing, when it has neither. Its body doesn't affect the
 *     result, so the branch is dropped and the flow continues.
 *
 * Throws when the branch returns more than one value, or returns a
 * record (a record return needs the per-field decomposition, which
 * the scalar path doesn't do).
 */
function clauseValue(
  clause: BranchBody,
  kind: MathKind,
  continuation: Continuation,
  field?: string,
): MathProviderJson | undefined {
  const returns = clause.body.filter((n) => MathReturnNode.is(n))
  if (returns.length > 1) {
    throw new Error(
      `Math: a branch has ${returns.length} returns. A branch returns `
      + 'exactly one value.',
    )
  }
  if (returns.length === 1) {
    return compileReturnValue((returns[0] as MathReturnNode).value, kind, field)
  }

  const nested = clause.body.filter((n) => MathIfNode.is(n) || MathSwitchNode.is(n))
  if (nested.length === 0) return undefined
  let result: Continuation = continuation
  for (let i = nested.length - 1; i >= 0; i--) {
    result = compileStructure(nested[i], kind, result, field)
  }
  return result as MathProviderJson
}

function compileReturnValue(
  value: unknown,
  kind: MathKind,
  field?: string,
): MathProviderJson {
  if (value === null || typeof value !== 'object') {
    throw new Error('Math: a branch must return a value.')
  }
  if (field === undefined) {
    if (!('kind' in value)) {
      throw new Error(
        'Math: a branch must return a single value, not a record. '
        + 'A scalar math block cannot return a record from a branch.',
      )
    }
    return compileValue(value as MathExpressionNode, kind)
  }
  const record = value as Record<string, unknown>
  const fieldValue = record[field]
  if (fieldValue === undefined) {
    throw new Error(
      `Math: the branch's returned record has no field '${field}'. `
      + 'A branch must return every field of the math block\'s output schema.',
    )
  }
  if (!('kind' in (fieldValue as object))) {
    throw new Error(
      `Math: the branch's returned record's field '${field}' is not a value.`,
    )
  }
  return compileValue(fieldValue as MathExpressionNode, kind)
}

function constantBound(
  value: number,
  kind: MathKind,
): JsonContextIntProvider | JsonContextFloatProvider {
  const bound = kind === 'integer' ? Math.trunc(value) : value
  return bound
}

function compileCaseBound(
  caseValue: MathCaseValue,
  kind: MathKind,
): JsonContextIntProvider | JsonContextFloatProvider {
  if (typeof caseValue === 'number') {
    return constantBound(caseValue, kind)
  }
  if (caseValue instanceof NBTPrimitive) {
    return constantBound(Number(caseValue.value), kind)
  }
  const node = caseValue.node
  return kind === 'integer'
    ? compileIntProvider(node)
    : compileFloatProvider(node)
}
