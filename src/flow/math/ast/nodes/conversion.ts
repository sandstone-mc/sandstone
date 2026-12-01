import * as util from 'util'
import type { SandstoneCore } from '../../../../core/sandstoneCore'
import { formatMathLeaf, getIndent } from '../inspectHelpers'
import type { MathKind } from '../MathExpressionNode'
import { MathExpressionNode } from '../MathExpressionNode'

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
  }

  get operands(): [MathExpressionNode] {
    return [this.source]
  }

  getValue() {
    return {
      type: 'Conversion',
      kind: this.kind,
      source: this.source.getValue(),
    }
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
