import type { SandstoneCore } from '../../../../core/sandstoneCore'
import type { MathKind } from '../MathExpressionNode'
import { MathExpressionNode } from '../MathExpressionNode'
import type { MathConditionNode } from '../MathConditionNode'
import type { MathNode } from '../MathNode'

export class ConditionalNode extends MathExpressionNode {
  static is(node: unknown): node is ConditionalNode {
    return node instanceof ConditionalNode
  }

  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    public condition: MathConditionNode,
    public onTrue: MathExpressionNode,
    public onFalse: MathExpressionNode,
    kind: MathKind = 'float',
  ) {
    super(sandstoneCore)
    this.kind = kind
    this.adoptChildren([condition, onTrue, onFalse])
  }

  override children(): MathNode[] {
    return [this.condition, this.onTrue, this.onFalse]
  }

  override rebuild(children: readonly MathNode[]): ConditionalNode {
    return new ConditionalNode(
      this.sandstoneCore,
      children[0] as MathConditionNode,
      children[1] as MathExpressionNode,
      children[2] as MathExpressionNode,
      this.kind,
    )
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.condition = children[0] as MathConditionNode
    this.onTrue = children[1] as MathExpressionNode
    this.onFalse = children[2] as MathExpressionNode
    this.adoptChildren(children)
    return this
  }

  /** @internal */
  get operands(): [MathExpressionNode, MathExpressionNode] {
    return [this.onTrue, this.onFalse]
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
