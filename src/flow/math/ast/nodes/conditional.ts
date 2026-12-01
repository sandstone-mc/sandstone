import type { SandstoneCore } from '../../../../core/sandstoneCore'
import type { MathKind } from '../MathExpressionNode'
import { MathExpressionNode } from '../MathExpressionNode'
import type { MathConditionNode } from '../MathConditionNode'

export class ConditionalNode extends MathExpressionNode {
  static is(node: unknown): node is ConditionalNode {
    return node instanceof ConditionalNode
  }

  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    readonly condition: MathConditionNode,
    readonly onTrue: MathExpressionNode,
    readonly onFalse: MathExpressionNode,
    kind: MathKind = 'float',
  ) {
    super(sandstoneCore)
    this.kind = kind
  }

  /** @internal */
  get operands(): [MathExpressionNode, MathExpressionNode] {
    return [this.onTrue, this.onFalse]
  }

  /** @internal */
  getValue() {
    return {
      type: 'Conditional',
      kind: this.kind,
      condition: this.condition.getValue(),
      onTrue: this.onTrue.getValue(),
      onFalse: this.onFalse.getValue(),
    }
  }

  /** @internal */
  getStructuralKey(): string {
    return `Conditional:${this.condition.getStructuralKey()}`
      + `:${this.onTrue.getStructuralKey()}:${this.onFalse.getStructuralKey()}`
  }

  /** @internal */
  evaluateAsConstant(): number | undefined {
    const condition = this.condition.evaluateConstant()
    if (condition === true) return this.onTrue.evaluateAsConstant()
    if (condition === false) return this.onFalse.evaluateAsConstant()
    return undefined
  }
}
