import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathNode } from './MathNode'

export type MathKind = 'float' | 'integer'
export abstract class MathExpressionNode extends MathNode {
  static is(node: unknown): node is MathExpressionNode {
    return node instanceof MathExpressionNode
  }

  abstract readonly kind: MathKind

  /**
   * Position of this node in its math block's input binding, when the node
   * itself represents one of the block's symbolic input slots. Input slots
   * identify by position rather than by their concrete data-point/score
   * address so an AST shared across invocations can treat them as variables.
   */
  inputSlot?: number

  constructor(sandstoneCore: SandstoneCore) {
    super(sandstoneCore)
  }

  /**
   * If this entire subtree is statically constant-foldable, return its
   * numeric value. Otherwise return `undefined`.
   *
   * Used by ConstantFoldingVisitor to collapse pure-constant
   * subexpressions into single `LiteralNode`s at compile time.
   *
   * Default: `undefined` (most nodes depend on inputs). Override in
   * pure-constant nodes (literal leaves, foldable ops over literals).
   * 
   * @internal
   */
  evaluateAsConstant(): number | undefined {
    void this
    return undefined
  }

  /**
   * Key describing this node's role as a math-block input. Two invocations
   * with identical input shape keys can share one AST.
   *
   * Leaves override this with stable, kind-aware keys; complex expressions
   * fall back to their structural identity.
   */
  getInputShapeKey(): string {
    return `complex:${this.getStructuralKey()}`
  }

  /** @internal */
  getStructuralKey(): string {
    return `${this.inspectClassName}#${this.index}`
  }
}