import type {
  JsonContextFloatProvider,
  JsonFloatRef,
} from '../../../arguments/generated/_json/data/number_provider/context_float.ts'
import type {
  JsonContextIntProvider,
  JsonIntRef,
} from '../../../arguments/generated/_json/data/number_provider/context_int.ts'
import type { JsonPredicateRef } from '../../../arguments/generated/_json/data/predicate.ts'
import type { MathKind } from '../ast/MathExpressionNode'
import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathNode } from '../ast/MathNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { MathContainerNode } from '../ast/MathContainerNode'
import { rootFlow } from '../ast/rootFlow'
import { ConversionNode } from '../ast/nodes/conversion'
import { LiteralNode } from '../ast/nodes/leaves'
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
import type { MathCaseValue, MathReturnSnapshot } from '../ast/nodes/control'

/**
 * A full branch path that reaches no valuable statement, causes a compile error.
 */
const NO_VALUE = Symbol('math-no-value')

type Continuation = MathProviderJson | typeof NO_VALUE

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
  return rootFlow(fn).branches
}

/**
 * Returns `undefined` when the function has no branch structure.
 *
 * A trailing top-level return is the fallback continuation for the last
 * branch structure (early-return semantics: `if (c) return a; return b`).
 */
export function compileBranchResult(
  fn: MathFunctionNode,
  kind: MathKind,
  field?: string,
): MathProviderJson | undefined {
  const { branches, returnNode } = rootFlow(fn)
  if (branches.length === 0) return undefined

  let result: Continuation = returnNode
    ? compileReturnValue(returnNode.value, kind, field)
    : NO_VALUE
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

  let result: Continuation = continuation
  if (elseClause && !alwaysTaken) {
    const elseValue = clauseValue(elseClause, kind, continuation, field)
    if (elseValue !== undefined) result = elseValue
  }

  // The chain's false path must have a value. An always-taken clause
  // makes the false path statically unreachable, so it doesn't need
  // one.
  if (!alwaysTaken && result === NO_VALUE) {
    throw new Error(`Math: the \`if\` chain in math block '${head.frame.function.resourceName ?? 'unknown'}' leaves a path (like an else statement) with no value`)
  }

  // Build the nested conditionals from the tail backwards: each
  // clause's false path is the rest of the chain.
  for (let i = liveClauses.length - 1; i >= 0; i--) {
    const clause = liveClauses[i]
    const value = clauseValue(clause, kind, result, field)
    // A clause with neither a return nor a nested branch contributes nothing
    if (value === undefined) continue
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

  if (result === NO_VALUE) {
    throw new Error(`Math: the \`if\` chain in math block '${head.frame.function.resourceName ?? 'unknown'}' results in logic with no value`)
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
  const dispatch = node.getDispatchNode()
  const dispatchProvider = kind === 'integer'
    ? compileIntProvider(dispatch)
    : compileFloatProvider(dispatch)

  const defaultValue = node.defaultCase
    ? clauseValue(node.defaultCase, kind, continuation, field)
    : undefined
  const defaultProvider: Continuation = defaultValue ?? continuation
  if (defaultProvider === NO_VALUE) {
    throw new Error(`Math: the \`switch\` leaves a path with no value ${node.frame.function.resourceName ?? 'unknown'}`)
  }

  const cases: Array<{ condition: JsonPredicateRef, value: MathProviderJson }> = []

  for (const staticCase of node.staticCases) {
    const value = clauseValue(staticCase, kind, defaultProvider, field) ?? defaultProvider
    const bound = compileCaseBound(staticCase.caseValue, kind)
    const condition: JsonPredicateRef = kind === 'integer'
      ? {
        type: 'minecraft:int_value_check',
        value: dispatchProvider as JsonIntRef,
        test: { min: bound as JsonIntRef, max: bound as JsonIntRef },
      }
      : {
        type: 'minecraft:float_value_check',
        value: dispatchProvider as JsonFloatRef,
        test: { min: bound as JsonFloatRef, max: bound as JsonFloatRef },
      }
    cases.push({ condition, value })
  }

  for (const conditionCase of node.conditionCases) {
    const condition = conditionCase.conditionCallback(
      node.dispatchValue as never,
    )
    const value = clauseValue(conditionCase, kind, defaultProvider, field) ?? defaultProvider
    cases.push({ condition: compileCondition(condition), value })
  }

  if (kind === 'integer') {
    const dispatcher: JsonContextIntProvider = {
      type: 'number_dispatcher',
      cases: cases.map(({ condition, value }) => ({
        condition,
        value: value as JsonIntRef,
      })),
      default: defaultProvider as JsonIntRef,
    }
    return dispatcher
  }
  const dispatcher: JsonContextFloatProvider = {
    type: 'number_dispatcher',
    cases: cases.map(({ condition, value }) => ({
      condition,
      value: value as JsonFloatRef,
    })),
    default: defaultProvider as JsonFloatRef,
  }
  return dispatcher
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
  clause: MathContainerNode,
  kind: MathKind,
  continuation: Continuation,
  field?: string,
): MathProviderJson | undefined {
  return compileStatementFlow(clause.body, kind, continuation, field)
}

/**
 * Compile a statement list in early-return order.
 *
 * Walk backwards: a `return` replaces the continuation for everything earlier
 * (so the first direct return wins and later statements are dead), and a
 * branch structure's false path continues into the flow after it. A body with
 * no return and no branch contributes nothing.
 */
function compileStatementFlow(
  body: readonly MathNode[],
  kind: MathKind,
  continuation: Continuation,
  field?: string,
): MathProviderJson | undefined {
  const hasFlow = body.some((node) =>
    MathReturnNode.is(node) || MathIfNode.is(node) || MathSwitchNode.is(node))
  if (!hasFlow) return undefined

  let result: Continuation = continuation
  for (let i = body.length - 1; i >= 0; i--) {
    const node = body[i]
    if (MathReturnNode.is(node)) {
      result = compileReturnValue(node.value, kind, field)
    } else if (MathIfNode.is(node) || MathSwitchNode.is(node)) {
      result = compileStructure(node, kind, result, field)
    }
  }
  return result === NO_VALUE ? undefined : result as MathProviderJson
}

function compileReturnValue(
  value: MathReturnSnapshot,
  kind: MathKind,
  field?: string,
): MathProviderJson {
  if (field === undefined) {
    if (!MathExpressionNode.is(value)) {
      throw new Error(
        'Math: a branch must return a single value, not a record. '
        + 'A scalar math block cannot return a record from a branch.',
      )
    }
    return compileValue(value, kind)
  }
  const record = value as Partial<Record<string, MathExpressionNode>>
  const fieldValue = record[field]
  if (fieldValue === undefined) {
    throw new Error(
      `Math: the branch's returned record has no field '${field}'. `
      + 'A branch must return every field of the math block\'s output schema.',
    )
  }
  if (!MathExpressionNode.is(fieldValue)) {
    throw new Error(
      `Math: the branch's returned record's field '${field}' is not a value.`,
    )
  }
  return compileValue(fieldValue, kind)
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
