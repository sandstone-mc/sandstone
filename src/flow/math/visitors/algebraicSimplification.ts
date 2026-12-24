import type { MathNode } from '../ast/MathNode'
import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { LiteralNode } from '../ast/nodes/leaves'
import { AggregateNode, BinaryOpNode, UnaryOpNode } from '../ast/nodes/operators'
import { MathVisitor } from './MathVisitor'

/**
 * In-place algebraic rewrites over the flow trail.
 *
 * Runs to a fixed point: each pass simplifies children in place (preserving
 * node identity for handles and return snapshots), then rewrites the node
 * itself when a rule applies. The runner still owns orphaning any node this
 * returns a replacement for.
 */
export class AlgebraicSimplificationVisitor extends MathVisitor {
  private _capturedNodes: Set<MathNode> = new Set()

  override execute(fn: MathFunctionNode): void {
    this.beginPass(fn)
    while (true) {
      this._capturedNodes = computeCapturedNodes(fn)

      this.runRootPass(fn)
      const changed = this.flushPass()
      this.beginPass(fn)

      if (!changed) break
    }
  }

  override visitBinaryOpNode(node: BinaryOpNode): MathNode {
    this.visitChildrenInPlace(node)
    return this.tryRewriteBinary(node) ?? node
  }

  override visitUnaryOpNode(node: UnaryOpNode): MathNode {
    this.visitChildrenInPlace(node)
    return this.tryRewriteUnary(node) ?? node
  }

  override visitAggregateNode(node: AggregateNode): MathNode {
    this.visitChildrenInPlace(node)
    return this.tryRewriteAggregate(node) ?? node
  }

  private tryRewriteBinary(node: BinaryOpNode): MathExpressionNode | undefined {
    const [a, b] = node.operands
    const core = node.sandstoneCore

    // sub(0, x) → negate(x). Identity: 0 - x = -x for all x.
    // NON-LITERAL rewrite — only safe when `node` is captured by
    // some other flow-trail expression (parent will mutate its
    // operand reference in place to wire the new unary in). At a
    // chain root (no parent), rewriting leaves a unary root that
    // the compiler doesn't emit — the chain silently produces no
    // command and the result storage stays at its default.
    if (LiteralNode.is(a) && a.value === 0 && node.op === 'sub') {
      if (!this._capturedNodes.has(node)) return undefined
      return new UnaryOpNode(core, 'negate', b)
    }

    // sub(x, x) → 0, div(x, x) → 1. Literal output — always
    // safe. The compiler inlines literal values; no chain-command
    // lifecycle depends on the wrapper node's identity.
    if (a.getStructuralKey() === b.getStructuralKey()) {
      switch (node.op) {
        case 'sub': return new LiteralNode(core, 0, node.kind)
        case 'div': return new LiteralNode(core, 1, node.kind)
        default: break
      }
    }

    // add(x, negate(x)) → 0. Literal output — always safe (same
    // reason as `sub(x, x) → 0`).
    if (node.op === 'add') {
      if (
        UnaryOpNode.is(b) &&
        b.op === 'negate' &&
        a.getStructuralKey() === b.operand.getStructuralKey()
      ) {
        return new LiteralNode(core, 0, node.kind)
      }
      if (
        UnaryOpNode.is(a) &&
        a.op === 'negate' &&
        a.operand.getStructuralKey() === b.getStructuralKey()
      ) {
        return new LiteralNode(core, 0, node.kind)
      }
    }

    return undefined
  }

  private tryRewriteUnary(node: UnaryOpNode): MathExpressionNode | undefined {
    // negate(negate(x)) → x. NON-LITERAL rewrite — only safe when
    // `node` is captured. At a chain root, rewriting leaves an
    // unwrapped operand that nothing references; the compiler
    // has no operator to emit and the result storage stays
    // unset. (At a captured position, the parent's in-place
    // operand reassignment wires the inner operand in cleanly.)
    if (
      node.op === 'negate' &&
      UnaryOpNode.is(node.operand) &&
      node.operand.op === 'negate'
    ) {
      if (!this._capturedNodes.has(node)) return undefined
      return node.operand.operand
    }
    return undefined
  }

  private tryRewriteAggregate(node: AggregateNode): MathExpressionNode | undefined {
    // Cancellation: drop `add([x, negate(x)])` pairs in any order.
    // Structural-identity comparison means `x` and `negate(x)` match
    // when their underlying operands match — different AST positions
    // for the same source literal both cancel.
    //
    // When the cancellation empties the list, `add([])` reduces to
    // the literal `0` (the additive identity). When a pair is
    // removed but other inputs remain, the aggregate keeps its
    // `add` shape; `ConstantFoldingVisitor.tryFilterAggregateInputs`
    // handles the downstream collapse (single survivor → its
    // operand, all-literal → constant).
    if (node.op !== 'add') return undefined

    const inputs = node.inputs
    const toRemove = new Set<MathExpressionNode>()
    for (let i = 0; i < inputs.length; i++) {
      const a = inputs[i]
      if (toRemove.has(a)) continue
      for (let j = i + 1; j < inputs.length; j++) {
        const b = inputs[j]
        if (toRemove.has(b)) continue
        // `a` is `negate(x)` and `b` matches `x`, OR vice versa.
        const aIsNeg = UnaryOpNode.is(a) && a.op === 'negate'
        const bIsNeg = UnaryOpNode.is(b) && b.op === 'negate'
        if (
          (aIsNeg && b.getStructuralKey() === a.operand.getStructuralKey()) ||
          (bIsNeg && a.getStructuralKey() === b.operand.getStructuralKey())
        ) {
          toRemove.add(a)
          toRemove.add(b)
          break
        }
      }
    }

    if (toRemove.size === 0) return undefined

    node.replaceChildren(inputs.filter((n) => !toRemove.has(n)))
    if (node.inputs.length === 0) {
      // All inputs cancelled — `add([])` = 0.
      return new LiteralNode(node.sandstoneCore, 0, node.kind)
    }
    // Some inputs remain — the parent keeps the aggregate node; the
    // in-place mutation above ensures the chain sees the filtered
    // input list. `tryFoldAllLiteralAggregate` in the constant
    // folder handles the all-literal collapse on the next pass.
    return undefined
  }
}

function computeCapturedNodes(fn: MathFunctionNode): Set<MathNode> {
  const captured = new Set<MathNode>()
  for (const node of fn.frame.trail) {
    if (BinaryOpNode.is(node)) {
      captured.add(node.operands[0])
      captured.add(node.operands[1])
    } else if (AggregateNode.is(node)) {
      for (const input of node.inputs) captured.add(input)
    } else if (UnaryOpNode.is(node)) {
      captured.add(node.operand)
    }
  }
  return captured
}
