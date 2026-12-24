import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathNode } from './MathNode'

export type MathKind = 'float' | 'integer'
export abstract class MathExpressionNode extends MathNode {
  static is(node: unknown): node is MathExpressionNode {
    return node instanceof MathExpressionNode
  }

  abstract readonly kind: MathKind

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

  /** @internal */
  getStructuralKey(): string {
    return `${this.inspectClassName}#${this.index}`
  }
}