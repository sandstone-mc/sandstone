import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { MathNode } from '../ast/MathNode'
import { LiteralNode, LoopIteratorNode } from '../ast/nodes/leaves'
import {
  MathFlowClauseNode,
  MathIfNode,
  MathLoopNode,
  MathSwitchNode,
} from '../ast/nodes/control'
import { MathVisitor } from './MathVisitor'
import { analyseLoop, findMarker, findMarkerInNodes } from './mathLoopAnalysis'
import {
  branchClauseMutations,
  clauseMutations,
  groupIntoChains,
} from './loopUnroll/chains'
import { copyStep } from './loopUnroll/clone'
import { foldStep } from './loopUnroll/fold'

export class MathLoopUnrollVisitor extends MathVisitor {
  override execute(fn: MathFunctionNode): void {
    const loops = findLoops(fn)
    if (loops.length === 0) return

    const iterations = new Map<MathLoopNode, number>()
    for (const loop of loops) {
      const analysis = analyseLoop(loop)
      iterations.set(loop, analysis.count)
      unrollLoop(fn, loop, analysis.count, analysis.initial, analysis.step)
    }

    fn.analyses.loop = { iterations }
  }
}

/**
 * Every loop in the function — including the ones nested in a branch
 * or in another loop.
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
  const marker = findMarkerInNodes(loop.bodyFrame.trail)
    ?? findMarkerInNodes(branchClauseMutations(loop.bodyFrame.trail))
    ?? findMarker(loop.condition)

  if (count === 0) {
    loop.bodyFrame.drain()
    loop.frame.replaceOwned(loop, [])
    removeLoopFromBody(fn, loop)
    return
  }

  if (marker) {
    MathNode.withFrame(
      loop.frame,
      () => unrollBody(loop, marker, count, initial, step),
      { record: false },
    )
  }

  removeLoopFromBody(fn, loop)
}

/**
 * The body of the loop, unrolled into the chain's updates.
 *
 * The loop statement is being flattened into its enclosing flow: this
 * drains the loop body's trail and transfers ownership of its nodes to
 * `loop.frame` (the frame that owns the loop statement). The moved nodes
 * keep `loop.bodyFrame` as their lexical provenance — only trail
 * ownership changes.
 */
function unrollBody(
  loop: MathLoopNode,
  marker: LoopIteratorNode,
  count: number,
  initial: number,
  step: number,
): void {
  const owned = loop.bodyFrame.drain()
  const branches = owned.filter((node): node is MathIfNode | MathSwitchNode =>
    MathIfNode.is(node) || MathSwitchNode.is(node))
  const clauseUpdates = branches.flatMap((branch) => clauseMutations(branch))

  const chains = groupIntoChains(owned, clauseUpdates)
  const copies: MathExpressionNode[] = []

  for (const chain of chains) {
    let incoming = chain.root

    for (let iteration = 0; iteration < count - 1; iteration++) {
      const value = initial + iteration * step
      const mapping = new Map<MathNode, MathNode>()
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

    const lastValue = initial + (count - 1) * step
    const lastLiteral = new LiteralNode(loop.sandstoneCore, lastValue, marker.kind)
    let state = incoming
    for (const chainStep of chain.steps) {
      const before = state
      const next = foldStep(chainStep, marker, lastLiteral, state) ?? state
      if (chainStep.kind === 'branch' && next !== before && !owned.includes(next)) {
        const headIndex = owned.indexOf(chainStep.head)
        owned.splice(headIndex >= 0 ? headIndex + 1 : owned.length, 0, next)
      }
      state = next
    }
  }

  loop.frame.replaceOwned(loop, [...copies, ...owned])
}

/**
 * Take the loop out of the body it was written in. Trail ownership of the
 * loop's body was already transferred by the unroll (or drained when the
 * loop runs zero times).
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
