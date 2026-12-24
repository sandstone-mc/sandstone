import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { MathReturnNode, type MathReturnSnapshot } from '../ast/nodes/control'
import { ConditionalNode } from '../ast/nodes/conditional'
import { AggregateNode, BinaryOpNode } from '../ast/nodes/operators'
import { MathAnalysisVisitor } from './MathVisitor'

export class ReturnHandleVisitor extends MathAnalysisVisitor<'returnHandle', string | null> {
  override readonly key = 'returnHandle' as const

  override analyze(fn: MathFunctionNode): string | null {
    // The chain analysis already classifies roots and assigns handle
    // IDs — pull its `rootToId` to translate the discovered root
    // into a stable handle name.
    const chainAnalysis = fn.analyses.chain
    if (!chainAnalysis) return null

    // The body's first (and usually only) entry is `MathReturnNode`.
    // For now the math layer only supports a single return at the
    // top level — multi-return is out of scope for v1.
    const first = fn.body[0]
    const ret = MathReturnNode.is(first) ? first : undefined
    return this.walkReturn(ret?.value, chainAnalysis.rootToId)
  }

  /**
   * Walk a return value back to its chain root and return that root's
   * handle ID — or null if no chain root is reachable (e.g. a return
   * of a literal).
   *
   * The walk mirrors the chain analysis's own: a node that IS a chain
   * root (a fresh handle's start node — a binary op built by one of
   * the `math.*` helpers, a conditional) is its own root, so its own
   * ID is the answer. A node that EXTENDS someone else's chain is
   * found by walking `operands[0]` / `inputs[0]` back to the root it
   * extends.
   *
   * Checking the node's own ID first is what makes a returned
   * binary op or conditional resolve: the chain analysis names such
   * an update after the op ITSELF, while the walk would otherwise
   * descend into its first operand and name the wrong chain.
   */
  private walkReturn(
    returnValue: MathReturnSnapshot | undefined,
    rootToId: Map<MathExpressionNode, string>,
  ): string | null {
    if (returnValue === undefined) return null
    if (!MathExpressionNode.is(returnValue)) return null
    let current: MathExpressionNode | undefined = returnValue
    const seen = new Set<MathExpressionNode>()
    while (current && !seen.has(current)) {
      seen.add(current)
      // The node's own ID — it is its own chain root.
      const ownId = rootToId.get(current)
      if (ownId) return ownId
      if (BinaryOpNode.is(current)) {
        current = current.operands[0]
        continue
      }
      if (AggregateNode.is(current)) {
        current = current.inputs[0]
        continue
      }
      if (ConditionalNode.is(current)) {
        current = current.onFalse
        continue
      }
      // Leaf — the returned value may itself BE a chain root (a
      // random, a storage read, a literal). There are no operands to
      // walk back through, so match it directly. Without this, a
      // returned leaf never folds into the result storage and the
      // math's result stays at its default.
      return rootToId.get(current) ?? null
    }
    return null
  }
}