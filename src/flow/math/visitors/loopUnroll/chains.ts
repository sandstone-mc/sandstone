import type { MathExpressionNode } from '../../ast/MathExpressionNode'
import type { MathNode } from '../../ast/MathNode'
import { AggregateNode, BinaryOpNode } from '../../ast/nodes/operators'
import { MathFlowClauseNode, MathIfNode, MathSwitchNode } from '../../ast/nodes/control'

/** A mutation or branch that becomes a conditional update. */
export type ChainStep = (
  | { kind: 'update', node: MathExpressionNode }
  | { kind: 'branch', head: MathIfNode | MathSwitchNode }
)

/** A chain the loop's body touches: its root and ordered steps. */
export interface Chain {
  root: MathExpressionNode,
  head: MathExpressionNode,
  steps: ChainStep[],
}

/**
 * The node a mutation extends; the handle's value before it.
 */
export function lhsOf(node: MathExpressionNode): MathExpressionNode | undefined {
  if (AggregateNode.is(node)) return node.inputs[0]
  if (BinaryOpNode.is(node)) return node.operands[0]
  return undefined
}

/**
 * Point a mutation at a different value.
 */
export function setLhs(node: MathExpressionNode, lhs: MathExpressionNode): void {
  if (AggregateNode.is(node)) {
    node.replaceChildren([lhs, ...node.inputs.slice(1)])
  } else if (BinaryOpNode.is(node)) {
    node.replaceChildren([lhs, node.operands[1]])
  }
}

/**
 * Group the body's mutations and branches into the chains they touch.
 */
export function groupIntoChains(owned: MathNode[], clauseUpdates: MathExpressionNode[]): Chain[] {
  const allUpdates = new Set<MathExpressionNode>([
    ...owned.filter((node): node is MathExpressionNode =>
      AggregateNode.is(node) || BinaryOpNode.is(node)),
    ...clauseUpdates,
  ])

  const rootOf = (node: MathExpressionNode): MathExpressionNode => {
    let current = node
    const seen = new Set<MathExpressionNode>()
    for (;;) {
      const lhs = lhsOf(current)
      if (!lhs || !allUpdates.has(lhs) || seen.has(current)) return lhs ?? current
      seen.add(current)
      current = lhs
    }
  }

  const chains = new Map<MathExpressionNode, Chain>()
  const chainOf = (root: MathExpressionNode): Chain => {
    const existing = chains.get(root)
    if (existing) return existing
    const chain: Chain = { root, head: root, steps: [] }
    chains.set(root, chain)
    return chain
  }

  for (const node of owned) {
    if (AggregateNode.is(node) || BinaryOpNode.is(node)) {
      chainOf(rootOf(node)).steps.push({ kind: 'update', node })
      continue
    }
    if (MathIfNode.is(node) || MathSwitchNode.is(node)) {
      const first = clauseMutations(node)[0]
      if (!first) continue
      chainOf(rootOf(first)).steps.push({ kind: 'branch', head: node })
    }
  }

  return [...chains.values()]
}

export function branchClauseMutations(owned: MathNode[]): MathExpressionNode[] {
  return owned
    .filter((node): node is MathIfNode | MathSwitchNode =>
      MathIfNode.is(node) || MathSwitchNode.is(node))
    .flatMap((branch) => clauseMutations(branch))
}

export function clauseMutations(branch: MathIfNode | MathSwitchNode): MathExpressionNode[] {
  const mutations: MathExpressionNode[] = []
  const collect = (body: MathNode[]) => {
    for (const node of body) {
      if (AggregateNode.is(node) || BinaryOpNode.is(node)) mutations.push(node)
    }
  }
  if (MathIfNode.is(branch)) {
    let clause: MathFlowClauseNode | undefined = branch
    while (clause) {
      collect(clause.bodyFrame.trail)
      clause = clause.nextFlowNode
    }
    return mutations
  }
  for (const switchCase of branch.staticCases) collect(switchCase.bodyFrame.trail)
  for (const switchCase of branch.conditionCases) collect(switchCase.bodyFrame.trail)
  if (branch.defaultCase) collect(branch.defaultCase.bodyFrame.trail)
  return mutations
}
