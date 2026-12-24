import * as util from 'util'
import type { SandstoneCore } from '../../../../core/sandstoneCore'
import { formatMathLeaf, getIndent } from '../inspectHelpers'
import type { MathKind } from '../MathExpressionNode'
import { MathExpressionNode } from '../MathExpressionNode'
import type { MathNode } from '../MathNode'

/**
 * Inserted by `NumericCoalescingVisitor` wherever an operand's kind (int / float) doesn't match the operator consuming it.
 */
export class ConversionNode extends MathExpressionNode {
  static is(node: unknown): node is ConversionNode {
    return node instanceof ConversionNode
  }

  /**
   * The kind of the value this conversion produces.
   */
  readonly kind: MathKind

  constructor(
    sandstoneCore: SandstoneCore,
    public source: MathExpressionNode,
    readonly targetKind: MathKind,
  ) {
    super(sandstoneCore)
    this.kind = targetKind
    this.adoptChildren([source])
  }

  get operands(): [MathExpressionNode] {
    return [this.source]
  }

  override children(): MathNode[] {
    return [this.source]
  }

  override rebuild(children: readonly MathNode[]): ConversionNode {
    return new ConversionNode(
      this.sandstoneCore,
      children[0] as MathExpressionNode,
      this.targetKind,
    )
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.source = children[0] as MathExpressionNode
    this.adoptChildren([this.source])
    return this
  }

  getStructuralKey(): string {
    return `Conversion(${this.kind}):${this.source.getStructuralKey()}`
  }

  evaluateAsConstant(): number | undefined {
    const value = this.source.evaluateAsConstant()
    if (value === undefined) return undefined
    if (this.kind === 'integer') {
      return Math.trunc(Math.fround(value))
    }
    return Math.fround(value)
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [
      ['kind', this.kind],
      ['source', this.source.inspectClassName],
    ], getIndent(options), this)
  }
}
