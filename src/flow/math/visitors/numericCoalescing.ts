import type { MathNode } from '../ast/MathNode'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathKind } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { ConversionNode } from '../ast/nodes/conversion'
import { AggregateNode, BinaryOpNode, UnaryOpNode } from '../ast/nodes/operators'
import { MathVisitor } from './MathVisitor'

export class NumericCoalescingVisitor extends MathVisitor {
  private readonly _freshConversions: ConversionNode[] = []

  override run(fn: MathFunctionNode): void {
    for (const node of fn.allNodes) {
      this.visit(node)
    }
    // The walk is done — publish the conversions. Assigning the
    // per-class index by hand mirrors what `MathNode`'s constructor
    // does for nodes built while the math stack is active (the stack
    // is empty during a visitor pass, so the constructor can't).
    for (const conversion of this._freshConversions) {
      this.publish(fn, conversion)
      this.publish(fn, conversion.source)
    }
    this._freshConversions.length = 0
  }

  /**
   * Add a node to the audit trail (if it isn't already there).
   *
   * The value a conversion WRAPS has to be in the trail too: when
   * the conversion sits at the head of a chain (an input whose value
   * is read in a different context than the value's own), the chain
   * analysis finds the chain's root by walking through the
   * conversion — and a root it can't see is a chain it can't
   * compile.
   */
  private publish(fn: MathFunctionNode, node: MathExpressionNode): void {
    if (fn.allNodes.includes(node)) return
    const cls = node.constructor.name
    const nextIndex = fn.perClassCounters.get(cls) ?? 0
    node.index = nextIndex
    fn.perClassCounters.set(cls, nextIndex + 1)
    fn.allNodes.push(node)
  }

  override visitBinaryOpNode(node: BinaryOpNode): MathNode {
    const oldL = node.operands[0]
    const oldR = node.operands[1]
    const newL = this.coerce(oldL, node.kind)
    const newR = this.coerce(oldR, node.kind)
    if (newL !== oldL) node.operands[0] = newL
    if (newR !== oldR) node.operands[1] = newR
    return node
  }

  override visitAggregateNode(node: AggregateNode): MathNode {
    for (let i = 0; i < node.inputs.length; i++) {
      const coerced = this.coerce(node.inputs[i], node.kind)
      if (coerced !== node.inputs[i]) {
        node.inputs[i] = coerced
      }
    }
    return node
  }

  override visitUnaryOpNode(node: UnaryOpNode): MathNode {
    const coerced = this.coerce(node.operand, node.kind)
    if (coerced !== node.operand) {
      node.operand = coerced
    }
    return node
  }

  private coerce(operand: MathExpressionNode, kind: MathKind): MathExpressionNode {
    if (operand.kind === kind) return operand
    const conversion = new ConversionNode(operand.sandstoneCore, operand, kind)
    this._freshConversions.push(conversion)
    return conversion
  }
}
