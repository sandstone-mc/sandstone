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

  // TODO: Does this need to exist?
  /**
   * Structural dump for now. Subclasses override to include their typed
   * payload (operands, type tag, etc.).
   * 
   * @internal
   */
  abstract getValue(): unknown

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
   * For binary operators: returns the value that makes the op an
   * identity (`a + 0 = a`, `a * 1 = a`, `a - 0 = a`, `a / 1 = a`).
   * Returns `undefined` if this op has no identity value, or this
   * isn't a binary op.
   *
   * Used by TrivialLiteralIdentityVisitor to simplify `x + 0` → `x`
   * and similar at compile time.
   * 
   * @internal
   */
  isIdentity(_op: string): number | undefined {
    return undefined
  }

  /**
   * For binary operators: returns the value that absorbs the operand
   * (`a * 0 = 0`, `0 * a = 0`). Returns `undefined` otherwise.
   *
   * Used by TrivialLiteralIdentityVisitor.
   * 
   * @internal
   */
  isAbsorbing(_op: string): number | undefined {
    return undefined
  }

  // TODO: This is bad, sometimes mcfunction logic has to run in the middle of a math function's logic; its not as simple as "do we need to do prep before evaluating the provider"
  // TODO: If this is just a marker for ^^^ then the comment should reflect that.
  /**
   * True iff this node's subtree has no side effects and can be
   * evaluated lazily by MC at provider-read time without an
   * mcfunction pre-eval. Default: `true` for most pure nodes. Override
   * for nodes that require setup (e.g., a polyfill that has to write
   * an intermediate to storage first).
   *
   * @internal
   */
  canEvaluateLazily(): boolean {
    return true
  }

  // TODO: This is weird, needs better docs
  /**
   * Storage paths this node writes during evaluation (empty for pure
   * nodes). Used by compiler when sequencing mcfunction-side
   * imperative ops. Default: empty.
   *
   * @internal
   */
  writesToStoragePaths(): string[] {
    return []
  }

  // TODO: This is weird, needs better docs
  /**
   * Storage paths this node reads from (implicit dependencies for
   * sequencing). Default: empty.
   *
   * @internal
   */
  readsFromStoragePaths(): string[] {
    void this
    return []
  }

  /** @internal */
  getStructuralKey(): string {
    return `${this.inspectClassName}#${this.index}`
  }
}

// TODO: wtf is this, can we get rid of this?
/**
 * Loose string alias for the binary op name used in identity/absorbing
 * queries. Kept loose so callers don't have to import the full
 * `BinaryOp` union from `nodes/operators.ts`.
 */
export type BinaryOpLike = string