import type { MathConditionNode } from '../ast/MathConditionNode'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathNode } from '../ast/MathNode'
import { CopyNode, isNBTNumericOperand, LiteralNode, LoopIteratorNode, nbtOperandToLiteral } from '../ast/nodes/leaves'
import { AggregateNode, BinaryOpNode, UnaryOpNode } from '../ast/nodes/operators'
import { ConversionNode } from '../ast/nodes/conversion'
import { ConditionalNode } from '../ast/nodes/conditional'
import {
  AndConditionNode,
  ComparisonConditionNode,
  NotConditionNode,
  OrConditionNode,
} from '../ast/nodes/conditions'
import {
  MathStaticCaseNode,
  MathConditionCaseNode,
  MathDefaultCaseNode,
  MathFlowClauseNode,
  MathIfNode,
  MathLoopNode,
  MathSwitchNode,
} from '../ast/nodes/control'
import type { MathCaseValue } from '../ast/nodes/control'
import { MathVisitor } from './MathVisitor'
import { analyseLoop, findMarker, findMarkerInNodes } from './mathLoopAnalysis'

export class MathLoopUnrollVisitor extends MathVisitor {
  override run(fn: MathFunctionNode): void {
    const loops = findLoops(fn)
    if (loops.length === 0) return

    const iterations = new Map<MathLoopNode, number>()
    for (const loop of loops) {
      const analysis = analyseLoop(loop)
      iterations.set(loop, analysis.count)
      unrollLoop(fn, loop, analysis.count, analysis.initial, analysis.step)
    }

    fn.analyses.set('loop', { iterations })
  }
}

/**
 * Every loop in the function — including the ones nested in a branch
 * or in another loop.
 *
 * The function's own body only holds the TOP-LEVEL statements, so the
 * walk descends into the branches' and cases' bodies.
 */
function findLoops(fn: MathFunctionNode): MathLoopNode[] {
  const loops: MathLoopNode[] = []

  const walkBody = (body: MathNode[]) => {
    for (const node of body) {
      if (MathLoopNode.is(node)) {
        loops.push(node)
        walkBody(node.body)
        continue
      }
      if (MathIfNode.is(node)) {
        // The chain: the `if` head, then its `elseIf` / `else` clauses.
        let clause: MathFlowClauseNode | undefined = node
        while (clause) {
          walkBody(clause.body)
          clause = clause.nextFlowNode
        }
        continue
      }
      if (MathSwitchNode.is(node)) {
        for (const switchCase of node.staticCases) walkBody(switchCase.body)
        for (const switchCase of node.conditionCases) walkBody(switchCase.body)
        if (node.defaultCase) walkBody(node.defaultCase.body)
      }
    }
  }

  walkBody(fn.body)
  return loops
}

/**
 * Unroll one loop into the straight-line flow.
 */
function unrollLoop(
  fn: MathFunctionNode,
  loop: MathLoopNode,
  count: number,
  initial: number,
  step: number,
): void {
  // The nodes the body created — the chain mutations, the branch
  // structures, and whatever else the body built along the way. They
  // live in the LOOP's trail: the loop is the active container while
  // the body runs, so the function's trail never sees them.
  const owned = loop.allNodes ?? []
  // The iterator placeholder — in the body's nodes, in the clauses'
  // mutations, or in the condition.
  const marker = findMarkerInNodes(owned)
    ?? findMarkerInNodes(branchClauseMutations(owned))
    ?? findMarker(loop.condition)

  // A loop that never runs contributes nothing: its body is dropped.
  if (count === 0) {
    loop.allNodes = []
    removeLoopFromBody(fn, loop)
    return
  }

  if (marker) {
    unrollBody(fn, loop, owned, marker, count, initial, step)
  }

  removeLoopFromBody(fn, loop)
}

/**
 * The body of the loop, unrolled into the chain's updates.
 */
function unrollBody(
  fn: MathFunctionNode,
  loop: MathLoopNode,
  owned: MathNode[],
  marker: LoopIteratorNode,
  count: number,
  initial: number,
  step: number,
): void {
  // The branches in the body — their clauses' mutations belong to the
  // chains the branches touch.
  const branches = owned.filter((node): node is MathIfNode | MathSwitchNode =>
    MathIfNode.is(node) || MathSwitchNode.is(node))
  const clauseUpdates = branches.flatMap((branch) => clauseMutations(branch))

  const chains = groupIntoChains(owned, clauseUpdates)

  // The copies — one set per iteration, all but the last.
  const copies: MathExpressionNode[] = []

  for (const chain of chains) {
    // What the next iteration's chain starts from: the chain's root
    // for the first iteration, the previous iteration's last node for
    // every later one.
    let incoming = chain.root

    for (let iteration = 0; iteration < count - 1; iteration++) {
      const value = initial + iteration * step
      const mapping = new Map<MathExpressionNode, MathExpressionNode>()
      let state = incoming
      for (const chainStep of chain.steps) {
        const copy = copyStep(chainStep, value, mapping, marker, state)
        if (copy) {
          state = copy
          copies.push(copy)
        }
      }
      incoming = state
    }

    // The ORIGINAL body is the LAST iteration: its iterator value is
    // folded into it, and its chain continues from the last copy.
    const lastValue = initial + (count - 1) * step
    const lastLiteral = new LiteralNode(loop.sandstoneCore, lastValue, marker.kind)
    let state = incoming
    for (const chainStep of chain.steps) {
      state = foldStep(chainStep, marker, lastLiteral, state) ?? state
    }
  }

  // The body is now part of the straight-line flow — its updates are
  // the chain's updates, not a branch's.
  for (const node of owned) {
    node.owner = fn
  }

  // The copies go in front of the original body, so the chain's
  // updates read in the order they run. The body takes the loop's
  // place in the function's trail — it is part of the straight-line
  // flow now.
  const at = fn.allNodes.indexOf(loop)
  loop.allNodes = []
  if (at >= 0) {
    fn.allNodes.splice(at, 1, ...copies, ...owned)
  } else {
    fn.allNodes.push(...copies, ...owned)
  }
}

/**
 * The LAST iteration — the original body — folded in place.
 *
 * The iterator's value goes into the body's own nodes, and the chain
 * continues from where the previous iteration left off. A branch
 * becomes a conditional update here too: the branch structure gives
 * way to the expression that says the same thing.
 */
function foldStep(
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

/**
 * A mutation or branch that becomes a conditional update.
 */
type ChainStep =
  | { kind: 'update', node: MathExpressionNode }
  | { kind: 'branch', head: MathIfNode | MathSwitchNode }

/**
 * A chain the loop's body touches: its root (the handle's own value)
 * and its steps, in the order they run.
 */
interface Chain {
  root: MathExpressionNode,
  head: MathExpressionNode,
  steps: ChainStep[],
}

/**
 * Group the body's mutations and branches into the chains they touch.
 *
 * A chain is identified by its ROOT — the value the handle holds
 * before the body's first mutation. The root is found by walking the
 * LHS back through the body's mutations, including the ones inside a
 * branch's clauses: a mutation after a branch continues the chain
 * the branch's clause was on.
 *
 * The steps of a chain are ordered by when they ran.
 */
function groupIntoChains(owned: MathNode[], clauseUpdates: MathExpressionNode[]): Chain[] {
  const allUpdates = new Set<MathExpressionNode>([
    ...owned.filter((node): node is MathExpressionNode =>
      AggregateNode.is(node) || BinaryOpNode.is(node)),
    ...clauseUpdates,
  ])

  // The chain a node belongs to — the root it reaches.
  const rootOf = (node: MathExpressionNode): MathExpressionNode => {
    let current = node
    const seen = new Set<MathExpressionNode>()
    for (;;) {
      const lhs = lhsOf(current)
      // The walk stops at the chain's ROOT — the value the handle
      // holds before the body's first mutation.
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
      // A branch with no mutation of its own doesn't touch a chain.
      if (!first) continue
      chainOf(rootOf(first)).steps.push({ kind: 'branch', head: node })
    }
  }

  return [...chains.values()]
}

function branchClauseMutations(owned: MathNode[]): MathExpressionNode[] {
  return owned
    .filter((node): node is MathIfNode | MathSwitchNode =>
      MathIfNode.is(node) || MathSwitchNode.is(node))
    .flatMap((branch) => clauseMutations(branch))
}

function clauseMutations(branch: MathIfNode | MathSwitchNode): MathExpressionNode[] {
  const mutations: MathExpressionNode[] = []
  const collect = (body: MathNode[]) => {
    for (const node of body) {
      if (AggregateNode.is(node) || BinaryOpNode.is(node)) mutations.push(node)
    }
  }
  if (MathIfNode.is(branch)) {
    let clause: MathFlowClauseNode | undefined = branch
    while (clause) {
      collect(clause.allNodes ?? [])
      clause = clause.nextFlowNode
    }
    return mutations
  }
  for (const switchCase of branch.staticCases) collect(switchCase.allNodes ?? [])
  for (const switchCase of branch.conditionCases) collect(switchCase.allNodes ?? [])
  if (branch.defaultCase) collect(branch.defaultCase.allNodes ?? [])
  return mutations
}

/**
 * A copy of one step of a chain, with the iterator's value folded in.
 *
 * A branch becomes a conditional update: the chain advances to the
 * clause's value when the condition holds, and stays where it is when
 * it doesn't.
 */
function copyStep(
  step: ChainStep,
  value: number,
  mapping: Map<MathExpressionNode, MathExpressionNode>,
  marker: LoopIteratorNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  if (step.kind === 'update') {
    const copy = cloneWithValue(step.node, value, mapping, marker)
    // The mutation continues the chain: its LHS is where the chain
    // stands now.
    if (state) setLhs(copy, state)
    return copy
  }
  return copyBranch(step.head, value, mapping, marker, state)
}

/**
 * A copy of a branch, as a conditional update on the chain.
 *
 * The branch's clauses are a "first match wins" chain, so the copy is
 * a nest of conditionals: each clause's value on the true side, the
 * rest of the chain on the false side.
 */
function copyBranch(
  branch: MathIfNode | MathSwitchNode,
  value: number,
  mapping: Map<MathExpressionNode, MathExpressionNode>,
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

    // The else clause (the last one) is the innermost false path.
    let result = state
    for (let i = clauses.length - 1; i >= 0; i--) {
      const clause = clauses[i]
      const clauseValue = clauseChainValue(clause, value, mapping, marker, state)
      if (clauseValue === undefined) continue
      const condition = 'condition' in clause
        ? cloneCondition(clause.condition as MathConditionNode, value, mapping, marker)
        : undefined
      if (!condition) {
        // The else clause — no condition, so its value IS the
        // chain's new state.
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
      mapping.set(clause as unknown as MathExpressionNode, result)
    }
    return result
  }

  return copySwitch(branch, value, mapping, marker, state)
}

/**
 * A copy of a switch, as a chain of conditional updates.
 *
 * The switch's cases are a "first match wins" list — the static
 * cases first, then the condition cases, then the default — so the
 * copy is the same nest of conditionals the `if` chain compiles to.
 */
function copySwitch(
  branch: MathSwitchNode,
  value: number,
  mapping: Map<MathExpressionNode, MathExpressionNode>,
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
      // The default case — no condition, so its value IS the chain's
      // new state.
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

function switchCases(
  branch: MathSwitchNode,
): Array<MathStaticCaseNode | MathConditionCaseNode | MathDefaultCaseNode> {
  return [
    ...branch.staticCases,
    ...branch.conditionCases,
    ...branch.defaultCase ? [branch.defaultCase] : [],
  ]
}

/**
 * The condition a switch case tests.
 *
 * A static case matches when the dispatch EQUALS the case's value; a
 * condition case matches when its own condition holds. The default
 * matches when nothing else did — it has no condition.
 */
function switchCaseCondition(
  branch: MathSwitchNode,
  switchCase: MathStaticCaseNode | MathConditionCaseNode | MathDefaultCaseNode,
  expr: (node: MathExpressionNode) => MathExpressionNode,
  condition: (c: MathConditionNode) => MathConditionNode,
): MathConditionNode | undefined {
  if (MathDefaultCaseNode.is(switchCase)) return undefined
  if (MathConditionCaseNode.is(switchCase)) {
    // The case's condition is built from the dispatch value's handle.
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

/**
 * The switch's dispatch value as an expression.
 */
function dispatchExpression(branch: MathSwitchNode): MathExpressionNode {
  const dispatch = branch.dispatchValue
  return (dispatch as { node?: MathExpressionNode }).node
    ?? (dispatch as MathExpressionNode)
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

/**
 * The chain's value after a clause — the clause's last mutation, or
 * where the chain stood when the clause started.
 */
function clauseChainValue(
  clause: MathFlowClauseNode | MathStaticCaseNode | MathConditionCaseNode | MathDefaultCaseNode,
  value: number,
  mapping: Map<MathExpressionNode, MathExpressionNode>,
  marker: LoopIteratorNode,
  state: MathExpressionNode | undefined,
): MathExpressionNode | undefined {
  const mutations = (clause.allNodes ?? []).filter((node): node is MathExpressionNode =>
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

/**
 * The LAST iteration's branch — folded in place into a conditional
 * update.
 *
 * The clause's mutations keep their identity (the chain points at
 * them), so the iterator's value goes into them in place. The
 * condition is rebuilt — its operands are `readonly` — but the
 * operands themselves are kept, so a condition that reads the chain
 * still reads the chain.
 */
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
    const mutations = (current.allNodes ?? []).filter((node): node is MathExpressionNode =>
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
      // The else clause — no condition, so its value IS the chain's
      // new state.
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

/**
 * The LAST iteration's switch — folded in place into a chain of
 * conditional updates.
 */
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
    const mutations = (switchCase.allNodes ?? []).filter((node): node is MathExpressionNode =>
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
  if (ComparisonConditionNode.is(condition)) {
    return new ComparisonConditionNode(
      condition.sandstoneCore,
      condition.op,
      replaceMarker(condition.left, marker, literal),
      replaceMarker(condition.right, marker, literal),
    )
  }
  if (AndConditionNode.is(condition)) {
    return new AndConditionNode(
      condition.sandstoneCore,
      condition.body.map((c) => foldCondition(c, marker, literal)),
    )
  }
  if (OrConditionNode.is(condition)) {
    return new OrConditionNode(
      condition.sandstoneCore,
      condition.body.map((c) => foldCondition(c, marker, literal)),
    )
  }
  if (NotConditionNode.is(condition)) {
    return new NotConditionNode(
      condition.sandstoneCore,
      foldCondition(condition.condition, marker, literal),
    )
  }
  return condition
}

function cloneCondition(
  condition: MathConditionNode,
  value: number,
  mapping: Map<MathExpressionNode, MathExpressionNode>,
  marker: LoopIteratorNode,
): MathConditionNode {
  if (ComparisonConditionNode.is(condition)) {
    const left = cloneWithValue(condition.left, value, mapping, marker)
    const right = cloneWithValue(condition.right, value, mapping, marker)
    return new ComparisonConditionNode(condition.sandstoneCore, condition.op, left, right)
  }
  if (AndConditionNode.is(condition)) {
    return new AndConditionNode(
      condition.sandstoneCore,
      condition.body.map((c) => cloneCondition(c, value, mapping, marker)),
    )
  }
  if (OrConditionNode.is(condition)) {
    return new OrConditionNode(
      condition.sandstoneCore,
      condition.body.map((c) => cloneCondition(c, value, mapping, marker)),
    )
  }
  if (NotConditionNode.is(condition)) {
    return new NotConditionNode(
      condition.sandstoneCore,
      cloneCondition(condition.condition, value, mapping, marker),
    )
  }
  return condition
}

/**
 * The node a mutation extends; the handle's value before it.
 */
function lhsOf(node: MathExpressionNode): MathExpressionNode | undefined {
  if (AggregateNode.is(node)) return node.inputs[0]
  if (BinaryOpNode.is(node)) return node.operands[0]
  return undefined
}

/**
 * Point a mutation at a different value.
 */
function setLhs(node: MathExpressionNode, lhs: MathExpressionNode): void {
  if (AggregateNode.is(node)) {
    node.inputs[0] = lhs
  } else if (BinaryOpNode.is(node)) {
    node.operands[0] = lhs
  }
}

/**
 * True when the tree mentions the iterator.
 */
function containsMarker(node: MathExpressionNode, marker: LoopIteratorNode): boolean {
  if (node === marker) return true
  if (AggregateNode.is(node)) {
    return node.inputs.some((input) => containsMarker(input, marker))
  }
  if (BinaryOpNode.is(node)) {
    return node.operands.some((operand) => containsMarker(operand, marker))
  }
  if (UnaryOpNode.is(node)) return containsMarker(node.operand, marker)
  if (ConversionNode.is(node)) return containsMarker(node.source, marker)
  if (CopyNode.is(node)) return containsMarker(node.source, marker)
  return false
}

/**
 * Fold the iterator's value into a tree, in place.
 *
 * The tree's own node is kept — the chain's links point at it — so
 * only its CHILDREN are rewritten. A child that has to be rebuilt
 * (an operand that is `readonly`) is replaced in its slot.
 */
function replaceMarker(
  node: MathExpressionNode,
  marker: LoopIteratorNode,
  literal: LiteralNode,
): MathExpressionNode {
  if (node === marker) return literal
  if (AggregateNode.is(node)) {
    for (let i = 0; i < node.inputs.length; i++) {
      node.inputs[i] = replaceMarker(node.inputs[i], marker, literal)
    }
    return node
  }
  if (BinaryOpNode.is(node)) {
    node.operands[0] = replaceMarker(node.operands[0], marker, literal)
    node.operands[1] = replaceMarker(node.operands[1], marker, literal)
    return node
  }
  if (UnaryOpNode.is(node)) {
    node.operand = replaceMarker(node.operand, marker, literal)
    return node
  }
  if (ConversionNode.is(node)) {
    return new ConversionNode(node.sandstoneCore, replaceMarker(node.source, marker, literal), node.targetKind)
  }
  if (CopyNode.is(node)) {
    return new CopyNode(node.sandstoneCore, replaceMarker(node.source, marker, literal))
  }
  if (ConditionalNode.is(node)) {
    return new ConditionalNode(
      node.sandstoneCore,
      node.condition,
      replaceMarker(node.onTrue, marker, literal),
      replaceMarker(node.onFalse, marker, literal),
      node.kind,
    )
  }
  if (containsMarker(node, marker)) {
    throw new Error(
      `_.Math.for: a loop body can't hold a ${node.constructor.name} yet.`,
    )
  }
  return node
}

/**
 * A copy of a tree, with the iterator's value folded in.
 *
 * Nodes that are shared (the chain's links) are copied once — the
 * mapping keeps the copy consistent with itself.
 */
function cloneWithValue(
  node: MathExpressionNode,
  value: number,
  mapping: Map<MathExpressionNode, MathExpressionNode>,
  marker: LoopIteratorNode,
): MathExpressionNode {
  const existing = mapping.get(node)
  if (existing) return existing

  if (LoopIteratorNode.is(node)) {
    const literal = new LiteralNode(node.sandstoneCore, value, node.kind)
    mapping.set(node, literal)
    return literal
  }
  if (AggregateNode.is(node)) {
    const inputs = node.inputs.map((input) => cloneWithValue(input, value, mapping, marker))
    const clone = new AggregateNode(node.sandstoneCore, node.op, inputs, node.kind)
    mapping.set(node, clone)
    return clone
  }
  if (BinaryOpNode.is(node)) {
    const operands = node.operands.map((operand) => cloneWithValue(operand, value, mapping, marker))
    const clone = new BinaryOpNode(node.sandstoneCore, node.op, operands as [MathExpressionNode, MathExpressionNode], node.kind)
    mapping.set(node, clone)
    return clone
  }
  if (UnaryOpNode.is(node)) {
    const operand = cloneWithValue(node.operand, value, mapping, marker)
    const clone = new UnaryOpNode(node.sandstoneCore, node.op, operand)
    mapping.set(node, clone)
    return clone
  }
  if (ConversionNode.is(node)) {
    const source = cloneWithValue(node.source, value, mapping, marker)
    const clone = new ConversionNode(node.sandstoneCore, source, node.targetKind)
    mapping.set(node, clone)
    return clone
  }
  if (CopyNode.is(node)) {
    const source = cloneWithValue(node.source, value, mapping, marker)
    const clone = new CopyNode(node.sandstoneCore, source)
    mapping.set(node, clone)
    return clone
  }
  if (ConditionalNode.is(node)) {
    const onTrue = cloneWithValue(node.onTrue, value, mapping, marker)
    const onFalse = cloneWithValue(node.onFalse, value, mapping, marker)
    const clone = new ConditionalNode(node.sandstoneCore, node.condition, onTrue, onFalse, node.kind)
    mapping.set(node, clone)
    return clone
  }
  // A leaf — a storage path, a score, a literal. It holds no
  // operations of its own, so it can be shared.
  if (containsMarker(node, marker)) {
    throw new Error(
      `_.Math.for: a loop body can't hold a ${node.constructor.name} yet.`,
    )
  }
  return node
}

/**
 * Take the loop out of the body it was written in.
 */
function removeLoopFromBody(fn: MathFunctionNode, loop: MathLoopNode): void {
  const bodies: MathNode[][] = [fn.body]
  for (const node of fn.body) {
    if (MathIfNode.is(node)) {
      let clause: MathFlowClauseNode | undefined = node
      while (clause) {
        bodies.push(clause.body)
        clause = clause.nextFlowNode
      }
    }
    if (MathSwitchNode.is(node)) {
      for (const switchCase of node.staticCases) bodies.push(switchCase.body)
      for (const switchCase of node.conditionCases) bodies.push(switchCase.body)
      if (node.defaultCase) bodies.push(node.defaultCase.body)
    }
    if (MathLoopNode.is(node)) bodies.push(node.body)
  }
  for (const body of bodies) {
    const at = body.indexOf(loop)
    if (at >= 0) {
      body.splice(at, 1)
      return
    }
  }
}

