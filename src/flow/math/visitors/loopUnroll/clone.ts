import type { MathConditionNode } from '../../ast/MathConditionNode'
import type { MathExpressionNode } from '../../ast/MathExpressionNode'
import type { MathNode } from '../../ast/MathNode'
import { isNBTNumericOperand, LiteralNode, LoopIteratorNode, nbtOperandToLiteral } from '../../ast/nodes/leaves'
import { AggregateNode, BinaryOpNode } from '../../ast/nodes/operators'
import { ConditionalNode } from '../../ast/nodes/conditional'
import { ComparisonConditionNode } from '../../ast/nodes/conditions'
import {
  MathConditionCaseNode,
  MathDefaultCaseNode,
  MathFlowClauseNode,
  MathIfNode,
  MathStaticCaseNode,
  MathSwitchNode,
} from '../../ast/nodes/control'
import type { MathCaseValue } from '../../ast/nodes/control'
import { setLhs } from './chains'
import type { ChainStep } from './chains'

/**
 * A copy of one step of a chain, with the iterator's value folded in.
 */
export function copyStep(
  step: ChainStep,
  value: number,
  mapping: Map<MathNode, MathNode>,
  marker: LoopIteratorNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  if (step.kind === 'update') {
    const copy = cloneWithValue(step.node, value, mapping, marker)
    if (state) setLhs(copy, state)
    return copy
  }
  return copyBranch(step.head, value, mapping, marker, state)
}

function copyBranch(
  branch: MathIfNode | MathSwitchNode,
  value: number,
  mapping: Map<MathNode, MathNode>,
  marker: LoopIteratorNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  if (MathIfNode.is(branch)) {
    const clauses: MathFlowClauseNode[] = []
    let clause: MathFlowClauseNode | undefined = branch
    while (clause) {
      clauses.push(clause)
      clause = clause.nextFlowNode
    }

    let result = state
    for (let i = clauses.length - 1; i >= 0; i--) {
      const clause = clauses[i]
      const clauseValue = clauseChainValue(clause, value, mapping, marker, state)
      if (clauseValue === undefined) continue
      const condition = 'condition' in clause
        ? cloneCondition(clause.condition as MathConditionNode, value, mapping, marker)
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
      mapping.set(clause, result)
    }
    return result
  }

  return copySwitch(branch, value, mapping, marker, state)
}

function copySwitch(
  branch: MathSwitchNode,
  value: number,
  mapping: Map<MathNode, MathNode>,
  marker: LoopIteratorNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  let result = state
  const cases = switchCases(branch)
  for (let i = cases.length - 1; i >= 0; i--) {
    const switchCase = cases[i]
    const caseValue = clauseChainValue(switchCase, value, mapping, marker, state)
    if (caseValue === undefined) continue
    const condition = switchCaseCondition(
      branch,
      switchCase,
      (node) => cloneWithValue(node, value, mapping, marker),
      (c) => cloneCondition(c, value, mapping, marker),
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

export function switchCases(
  branch: MathSwitchNode,
): Array<MathStaticCaseNode | MathConditionCaseNode | MathDefaultCaseNode> {
  return [
    ...branch.staticCases,
    ...branch.conditionCases,
    ...branch.defaultCase ? [branch.defaultCase] : [],
  ]
}

export function switchCaseCondition(
  branch: MathSwitchNode,
  switchCase: MathStaticCaseNode | MathConditionCaseNode | MathDefaultCaseNode,
  expr: (node: MathExpressionNode) => MathExpressionNode,
  condition: (c: MathConditionNode) => MathConditionNode,
): MathConditionNode | undefined {
  if (MathDefaultCaseNode.is(switchCase)) return undefined
  if (MathConditionCaseNode.is(switchCase)) {
    const conditionCase = switchCase as MathConditionCaseNode
    return condition(conditionCase.conditionCallback(branch.dispatchValue as never))
  }
  const staticCase = switchCase as MathStaticCaseNode
  const dispatch = dispatchExpression(branch)
  return new ComparisonConditionNode(
    branch.sandstoneCore,
    '==',
    expr(dispatch),
    expr(caseValueExpression(branch, staticCase.caseValue)),
  )
}

function dispatchExpression(branch: MathSwitchNode): MathExpressionNode {
  return branch.getDispatchNode()
}

function caseValueExpression(branch: MathSwitchNode, caseValue: MathCaseValue): MathExpressionNode {
  if (typeof caseValue === 'number') {
    return new LiteralNode(branch.sandstoneCore, caseValue, dispatchExpression(branch).kind)
  }
  if (isNBTNumericOperand(caseValue)) {
    return nbtOperandToLiteral(branch.sandstoneCore, caseValue)
  }
  return caseValue.node
}

function clauseChainValue(
  clause: MathFlowClauseNode | MathStaticCaseNode | MathConditionCaseNode | MathDefaultCaseNode,
  value: number,
  mapping: Map<MathNode, MathNode>,
  marker: LoopIteratorNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  const mutations = clause.bodyFrame.trail.filter((node): node is MathExpressionNode =>
    AggregateNode.is(node) || BinaryOpNode.is(node))
  if (mutations.length === 0) return state
  let last = state
  for (const mutation of mutations) {
    const copy = cloneWithValue(mutation, value, mapping, marker)
    if (last) setLhs(copy, last)
    last = copy
  }
  return last
}

function cloneCondition(
  condition: MathConditionNode,
  value: number,
  mapping: Map<MathNode, MathNode>,
  marker: LoopIteratorNode,
): MathConditionNode {
  void marker
  return cloneNodeWithValue(condition, value, mapping) as MathConditionNode
}

/**
 * Fold the iterator's value into a tree in place. The node identity is
 * preserved because handles and return snapshots still point at these nodes.
 */
export function replaceMarker(
  node: MathExpressionNode,
  marker: LoopIteratorNode,
  literal: LiteralNode,
): MathExpressionNode {
  return replaceMarkerInPlace(node, marker, literal) as MathExpressionNode
}

function replaceMarkerInPlace(
  node: MathNode,
  marker: LoopIteratorNode,
  literal: LiteralNode,
): MathNode {
  if (node === marker) return literal
  return node.mapChildrenInPlace((child) => replaceMarkerInPlace(child, marker, literal))
}

/**
 * Fold the iterator's value into a tree, rebuilding changed nodes instead of
 * mutating them.
 */
export function replaceMarkerCopy(
  node: MathNode,
  marker: LoopIteratorNode,
  literal: LiteralNode,
): MathNode {
  if (node === marker) return literal
  return node.mapChildren((child) => replaceMarkerCopy(child, marker, literal))
}

function cloneWithValue(
  node: MathExpressionNode,
  value: number,
  mapping: Map<MathNode, MathNode>,
  marker: LoopIteratorNode,
): MathExpressionNode {
  void marker
  return cloneNodeWithValue(node, value, mapping) as MathExpressionNode
}

function cloneNodeWithValue(
  node: MathNode,
  value: number,
  mapping: Map<MathNode, MathNode>,
): MathNode {
  const existing = mapping.get(node)
  if (existing) return existing

  if (LoopIteratorNode.is(node)) {
    const literal = new LiteralNode(node.sandstoneCore, value, node.kind)
    mapping.set(node, literal)
    return literal
  }

  const clone = node.mapChildren((child) => cloneNodeWithValue(child, value, mapping))
  if (clone !== node) mapping.set(node, clone)
  return clone
}
