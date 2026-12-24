import type { MathConditionNode } from '../../ast/MathConditionNode'
import type { MathExpressionNode } from '../../ast/MathExpressionNode'
import type { LiteralNode, LoopIteratorNode } from '../../ast/nodes/leaves'
import { AggregateNode, BinaryOpNode } from '../../ast/nodes/operators'
import { ConditionalNode } from '../../ast/nodes/conditional'
import { MathFlowClauseNode, MathIfNode, MathSwitchNode } from '../../ast/nodes/control'
import { setLhs } from './chains'
import type { ChainStep } from './chains'
import { replaceMarker, replaceMarkerCopy, switchCases, switchCaseCondition } from './clone'

/**
 * The LAST iteration — the original body — folded in place into a conditional
 * update (or a direct update for straight-line steps).
 */
export function foldStep(
  chainStep: ChainStep,
  marker: LoopIteratorNode,
  literal: LiteralNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  if (chainStep.kind === 'update') {
    replaceMarker(chainStep.node, marker, literal)
    if (state) setLhs(chainStep.node, state)
    return chainStep.node
  }
  if (MathIfNode.is(chainStep.head)) {
    return foldBranch(chainStep.head, marker, literal, state)
  }
  return foldSwitch(chainStep.head, marker, literal, state)
}

function foldBranch(
  branch: MathIfNode,
  marker: LoopIteratorNode,
  literal: LiteralNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  const clauses: MathFlowClauseNode[] = []
  let clause: MathFlowClauseNode | undefined = branch
  while (clause) {
    clauses.push(clause)
    clause = clause.nextFlowNode
  }

  let result = state
  for (let i = clauses.length - 1; i >= 0; i--) {
    const current = clauses[i]
    const mutations = current.bodyFrame.trail.filter((node): node is MathExpressionNode =>
      AggregateNode.is(node) || BinaryOpNode.is(node))
    let clauseValue = state
    for (const mutation of mutations) {
      replaceMarker(mutation, marker, literal)
      if (clauseValue) setLhs(mutation, clauseValue)
      clauseValue = mutation
    }
    if (!clauseValue) continue
    const condition = 'condition' in current
      ? foldCondition(current.condition as MathConditionNode, marker, literal)
      : undefined
    if (!condition) {
      result = clauseValue
      continue
    }
    result = new ConditionalNode(
      branch.sandstoneCore,
      condition,
      clauseValue,
      result ?? clauseValue,
      clauseValue.kind,
    )
  }
  return result
}

function foldSwitch(
  branch: MathSwitchNode,
  marker: LoopIteratorNode,
  literal: LiteralNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  let result = state
  const cases = switchCases(branch)
  for (let i = cases.length - 1; i >= 0; i--) {
    const switchCase = cases[i]
    const mutations = switchCase.bodyFrame.trail.filter((node): node is MathExpressionNode =>
      AggregateNode.is(node) || BinaryOpNode.is(node))
    let caseValue = state
    for (const mutation of mutations) {
      replaceMarker(mutation, marker, literal)
      if (caseValue) setLhs(mutation, caseValue)
      caseValue = mutation
    }
    if (!caseValue) continue
    const condition = switchCaseCondition(
      branch,
      switchCase,
      (node) => replaceMarker(node, marker, literal),
      (c) => foldCondition(c, marker, literal),
    )
    if (!condition) {
      result = caseValue
      continue
    }
    result = new ConditionalNode(
      branch.sandstoneCore,
      condition,
      caseValue,
      result ?? caseValue,
      caseValue.kind,
    )
  }
  return result
}

function foldCondition(
  condition: MathConditionNode,
  marker: LoopIteratorNode,
  literal: LiteralNode,
): MathConditionNode {
  return replaceMarkerCopy(condition, marker, literal) as MathConditionNode
}
