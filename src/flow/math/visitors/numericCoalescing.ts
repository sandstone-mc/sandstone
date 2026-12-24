import type { MathNode } from '../ast/MathNode'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathKind } from '../ast/MathExpressionNode'
import { ConversionNode } from '../ast/nodes/conversion'
import { AggregateNode, BinaryOpNode, UnaryOpNode } from '../ast/nodes/operators'
import { MathVisitor } from './MathVisitor'

/**
 * In-place numeric-kind bridging. Recurses explicitly through every child so
 * nested operators are bridged during the same traversal instead of relying on
 * the runner's independent root-trail walk; node identity is preserved.
 */
export class NumericCoalescingVisitor extends MathVisitor {
  override visitBinaryOpNode(node: BinaryOpNode): MathNode {
    this.visitChildrenInPlace(node)
    const [left, right] = node.operands
    const newL = this.coerce(left, node.kind)
    const newR = this.coerce(right, node.kind)
    if (newL !== left || newR !== right) node.replaceChildren([newL, newR])
    return node
  }

  override visitAggregateNode(node: AggregateNode): MathNode {
    this.visitChildrenInPlace(node)
    const inputs = node.inputs.map((input) => this.coerce(input, node.kind))
    if (inputs.some((n, i) => n !== node.inputs[i])) {
      node.replaceChildren(inputs)
    }
    return node
  }

  override visitUnaryOpNode(node: UnaryOpNode): MathNode {
    this.visitChildrenInPlace(node)
    const coerced = this.coerce(node.operand, node.kind)
    if (coerced !== node.operand) {
      node.replaceChildren([coerced])
    }
    return node
  }

  private coerce(operand: MathExpressionNode, kind: MathKind): MathExpressionNode {
    if (operand.kind === kind) return operand
    this.claim(operand)
    return new ConversionNode(operand.sandstoneCore, operand, kind)
  }
}
