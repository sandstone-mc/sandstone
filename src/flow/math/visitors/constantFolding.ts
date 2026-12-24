import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MathNode } from '../ast/MathNode'
import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathKind } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { LiteralNode, CopyNode, validateInt32 } from '../ast/nodes/leaves'
import { rootFlow } from '../ast/rootFlow'
import { MathFlowClauseNode, MathIfNode, MathReturnNode, type MathReturnSnapshot } from '../ast/nodes/control'
import { AggregateNode, BinaryOpNode, UnaryOpNode } from '../ast/nodes/operators'
import { ConversionNode } from '../ast/nodes/conversion'
import { MathVisitor } from './MathVisitor'

/**
 * In-place constant folding over the flow trail. Children are folded in place
 * first (preserving node identity), then the node itself is folded to a
 * literal replacement when possible. The runner owns orphaning that
 * replacement's old node.
 */
export class ConstantFoldingVisitor extends MathVisitor {
  onEnd(fn: MathFunctionNode): void {
    // Constant-result handoff: if the math function's return
    // value is now a Literal (because every operator on the
    // chain folded away), record it on `fn.constantResult` so
    // the chain analysis can produce one synthetic update whose
    // expression IS the literal. Without this handoff the
    // chain analysis would produce no updates (the literal
    // isn't a BinaryOp or Aggregate), and the compiler would
    // emit no command.
    const { branches, returnNode } = rootFlow(fn)
    if (branches.length === 0 && MathReturnNode.is(returnNode) && LiteralNode.is(returnNode.value)) {
      fn.constantResult = returnNode.value
    }
  }

  override visitBinaryOpNode(node: BinaryOpNode): MathNode {
    this.visitChildrenInPlace(node)
    const folded = this.tryFoldBinary(node)
    if (folded === undefined) return node
    return folded
  }

  override visitAggregateNode(node: AggregateNode): MathNode {
    this.visitChildrenInPlace(node)

    // Aggregate identity filter: drop 0s from `add`, 1s from `mul`.
    // Rewrites `node.inputs` in place. Absorbing literal (0 in `mul`)
    // short-circuits to a constant. After filtering, if only one
    // non-identity input survives, drop the aggregate entirely.
    const filtered = this.tryFilterAggregateInputs(node)
    if (filtered !== undefined) {
      return filtered
    }

    // Partial constant folding: the constant inputs collapse into a
    // single constant, so `add([x, 1, 2, 3])` becomes `add([x, 6])`.
    this.tryFoldConstantInputs(node)

    // All-literal evaluation.
    return this.tryFoldAllLiteralAggregate(node) ?? node
  }

  override visitUnaryOpNode(node: UnaryOpNode): MathNode {
    this.visitChildrenInPlace(node)
    return this.tryFoldUnary(node) ?? node
  }

  override visitConversionNode(node: ConversionNode): MathNode {
    this.visitChildrenInPlace(node)

    // A conversion of a constant source folds to a constant of the
    // conversion's OWN kind: `from_float(2.5)` is the integer `2`,
    // `from_int(7)` is the float `7.0`.
    const value = node.evaluateAsConstant()
    if (value === undefined) return node
    const folded = this.literal(node.sandstoneCore, value, node.kind)
    return folded
  }

  override visitMathReturnNode(node: MathReturnNode): MathNode {
    // `node.value` is the snapshot taken at `_.return` time:
    //   - scalar return → a Float/Integer handle's current `node`
    //     (a `MathExpressionNode`)
    //   - record return → `{ [field]: MathExpressionNode }` (each
    //     field's handle's current `node`)
    let current: MathReturnSnapshot = node.value
    if (MathExpressionNode.is(current)) {
      const folded = this.foldExpression(current)
      if (MathExpressionNode.is(folded) && folded !== current) {
        current = folded
        node.value = folded
        folded.parent = node
      }
    }
    // Scalar constant: a single `MathExpressionNode` that folded to
    // a literal. Promote to `fn.constantResult` so the chain analysis
    // emits a synthetic update.
    if (MathExpressionNode.is(current)) {
      let final = current
      if (CopyNode.is(final) && LiteralNode.is(final.source)) {
        final = final.source
      }
      // A return INSIDE a branch is the branch's value, not the
      // block's result. The block's result comes from the branch
      // structure. Only a top-level return promotes a folded literal
      // to the block's constant result.
      if (
        LiteralNode.is(final)
        && this.isTopLevelReturn(node)
        && rootFlow(this._fn!).branches.length === 0
      ) {
        this._fn!.constantResult = final
      }
      return node
    }
    // Record return: `_.return({ x: handle, y: handle })`. Fold every
    // field and write the replaced expressions back into the snapshot so
    // later compilers (branches especially) see the folded tree.
    if (
      current !== null &&
      typeof current === 'object'
      && !Array.isArray(current)
      && Object.getPrototypeOf(current) === Object.prototype
    ) {
      const nextRecord: Record<string, MathExpressionNode> = {}
      for (const [key, value] of Object.entries(current)) {
        let v: MathNode = value
        if (MathExpressionNode.is(v)) {
          v = this.foldExpression(v)
        }
        if (CopyNode.is(v) && LiteralNode.is(v.source)) {
          v = v.source
        }
        const fieldValue = MathExpressionNode.is(v)
          ? v
          : value as MathExpressionNode
        fieldValue.parent = node
        nextRecord[key] = fieldValue
        if (
          LiteralNode.is(fieldValue)
          && this.isTopLevelReturn(node)
          && rootFlow(this._fn!).branches.length === 0
        ) {
          if (!this._fn!.recordConstantResult) this._fn!.recordConstantResult = {}
          this._fn!.recordConstantResult[key] = fieldValue.value
        }
      }
      node.value = nextRecord
    }
    return node
  }

  /**
   * True iff the return belongs to the math function's own body (not
   * to a branch).
   */
  private isTopLevelReturn(node: MathReturnNode): boolean {
    return node.frame === this._fn.frame
  }

  override visitMathIfNode(node: MathIfNode): MathNode {
    // The branch structure's VALUE is resolved by the branch compiler
    // (which owns the "first match wins" semantics), so the folder
    // must NOT drop the chain here: a statically-known condition is
    // resolved at compile time, where the taken branch's value
    // replaces the whole chain.
    //
    // What the folder does own is the clause's BODY. Fold it and
    // the rest of the chain so a dead branch's expressions are
    // folded too.
    this.visitBodyInPlace(node)
    const next = node.nextFlowNode
    if (next) {
      const visited = this.visit(next)
      if (visited !== next) {
        node.nextFlowNode = visited as MathFlowClauseNode
      }
    }
    return node
  }

  /**
   * Visit a value to a fixed point. Each step advances to the returned node;
   * the cache in `visit` guarantees repeated nodes are not recomputed.
   */
  private foldExpression(node: MathExpressionNode): MathNode {
    let current: MathNode = node
    for (let iter = 0; iter < 32 && MathExpressionNode.is(current); iter++) {
      const next = this.visit(current)
      if (next === current) return current
      current = next
    }
    return current
  }

  // -------------------------------------------------------------------------
  // Fold logic
  // -------------------------------------------------------------------------

  private tryFoldBinary(node: BinaryOpNode): LiteralNode | MathExpressionNode | undefined {
    const [a, b] = node.operands

    // Identity rules with a literal on either side. The literal
    // collapses; the other side survives regardless of being
    // constant or not.
    if (LiteralNode.is(a) && a.value === 0) {
      switch (node.op) {
        case 'add': return b // 0 + x = x
        case 'mul': return a // 0 * x = 0
        case 'div': return a // 0 / x = 0
        case 'pow': return this.literal(node.sandstoneCore, 1, node.kind) // 0^x = 1 for x > 0
        // sub(0, x) → negate(x) lives in AlgebraicSimplificationVisitor
        // (changes op shape, doesn't fold to a constant).
        default: break
      }
    }
    if (LiteralNode.is(b) && b.value === 0) {
      switch (node.op) {
        case 'add': return a // x + 0 = x
        case 'sub': return a // x - 0 = x
        case 'mul': return this.literal(node.sandstoneCore, 0, node.kind) // x * 0 = 0
        case 'pow': return this.literal(node.sandstoneCore, 1, node.kind) // x^0 = 1
        default: break
      }
    }
    if (LiteralNode.is(a) && a.value === 1 && node.op === 'mul') return b
    if (LiteralNode.is(b) && b.value === 1) {
      switch (node.op) {
        case 'mul': return a // x * 1 = x
        case 'div': return a // x / 1 = x
        case 'pow': return a // x^1 = x
        default: break
      }
    }

    // Both operands literal: evaluate to a constant.
    const value = node.evaluateAsConstant()
    if (value === undefined) return undefined
    const folded = this.literal(node.sandstoneCore, value, node.kind)
    return folded
  }

  /**
   * Aggregate identity filter. Returns:
   *   - `LiteralNode` when an absorbing literal is present (e.g.
   *     `mul([0, ...])` → `0`) or when filtering leaves an empty
   *     input list (e.g. `add([0])` → `0`).
   *   - The single surviving operand when filtering reduces the
   *     input list to one non-identity element (e.g. `mul([1, x])`
   *     → `x`). Caller's in-place mutation wires it in.
   *   - `undefined` when no filterable identity literals exist
   *     AND the input list has more than one non-identity
   *     survivor (defer to all-literal evaluation).
   *
   * Filters `node.inputs` IN PLACE; if the caller chooses not to
   * fold (returns `undefined`), the in-place filtering still
   * applies for the next fold attempt.
   */
  private tryFilterAggregateInputs(node: AggregateNode): LiteralNode | MathExpressionNode | undefined {
    if (node.op !== 'add' && node.op !== 'mul') return undefined
    const identity = node.op === 'add' ? 0 : 1
    const absorbing = node.op === 'mul' ? 0 : null

    // Absorbing literal short-circuits regardless of other inputs.
    if (absorbing !== null) {
      const hasAbsorber = node.inputs.some(
        (n) => LiteralNode.is(n) && n.value === absorbing,
      )
      if (hasAbsorber) return this.literal(node.sandstoneCore, absorbing, node.kind)
    }

    // Filter identity literals.
    const before = node.inputs.length
    const filtered = node.inputs.filter(
      (n) => !LiteralNode.is(n) || n.value !== identity,
    )
    if (filtered.length === before) return undefined // no-op

    node.replaceChildren(filtered)

    if (filtered.length === 0) {
      // All inputs were identity literals (e.g. add([0, 0]) or
      // mul([1, 1])). The aggregate reduces to the identity value.
      return this.literal(node.sandstoneCore, identity, node.kind)
    }
    if (filtered.length === 1) {
      // Only one input left: drop the aggregate entirely.
      // Unwrap `CopyNode`-of-`LiteralNode` so the chain analysis
      // sees the literal as the chain root (the synthetic
      // constant promote only fires on `LiteralNode`).
      let survivor: MathExpressionNode = filtered[0]
      if (CopyNode.is(survivor)) {
        const source = survivor.source
        if (LiteralNode.is(source)) survivor = source
      }
      return survivor
    }
    // Multiple survivors. Input list is now smaller but the
    // aggregate still has work to do. Signal "no fold" so the
    // caller can try all-literal evaluation next.
    return undefined
  }

  /**
   * Fold the CONSTANT inputs of an aggregate into one.
   *
   * `add([x, 1, 2, 3])` → `add([x, 6])`: the constants collapse into
   * a single literal and the aggregate keeps the rest. This is what
   * keeps an unrolled loop's provider small: a loop that adds 0…99
   * becomes one `add` with a single constant beside the accumulator.
   *
   * Only the ops whose constant inputs combine into a single constant
   * are folded: `add` (their sum), `mul` (their product), `min` (the
   * smallest), `max` (the largest). `avg` and `length` count their
   * inputs, so their constants are part of the count and can't be
   * pulled out of it.
   *
   * The aggregate's FIRST input is left alone: it is the chain's
   * root (the handle's own value) and folding it would change the
   * chain's identity.
   *
   * In the float family the constants are combined in double
   * precision and rounded once, where MC's runtime rounds after every
   * operation. The folded value is the more accurate of the two: it
   * has fewer roundings in it.
   */
  private tryFoldConstantInputs(node: AggregateNode): void {
    if (node.op !== 'add' && node.op !== 'mul' && node.op !== 'min' && node.op !== 'max') return

    const constants: number[] = []
    const absorbed: MathExpressionNode[] = []
    let firstConstantAt = -1
    node.inputs.forEach((input, index) => {
      if (index === 0) return
      const value = input.evaluateAsConstant()
      if (value === undefined) return
      constants.push(value)
      absorbed.push(input)
      if (firstConstantAt < 0) firstConstantAt = index
    })
    // One constant is already as small as it gets.
    if (constants.length < 2) return

    let folded: number
    switch (node.op) {
      case 'add': folded = constants.reduce((a, b) => a + b, 0); break
      case 'mul': folded = constants.reduce((a, b) => a * b, 1); break
      case 'min': folded = Math.min(...constants); break
      case 'max': folded = Math.max(...constants); break
      default: return
    }

    if (node.kind === 'integer' && validateInt32(folded)) return

    const literal = this.literal(node.sandstoneCore, folded, node.kind)

    // The constants collapse into the first one's place.
    const inputs = node.inputs.filter((input) => !absorbed.includes(input))
    inputs.splice(firstConstantAt, 0, literal)
    node.replaceChildren(inputs)

    for (const input of absorbed) {
      this.orphan(input)
    }
  }

  private tryFoldAllLiteralAggregate(node: AggregateNode): LiteralNode | undefined {
    // Accept any node whose `evaluateAsConstant` returns a number.
    // Includes LiteralNode directly, plus CopyNode unwrapping to
    // one (a copy that wraps a known-constant input).
    const values = node.inputs.map((i) => i.evaluateAsConstant())
    if (values.some((v) => v === undefined)) return undefined
    // The aggregate's OWN evaluation decides the folded value. An
    // aggregate whose inputs are constant can still refuse to fold
    // (integer `avg` leaves the rounding to MC's runtime), and
    // folding it anyway would produce `NaN`.
    const value = node.evaluateAsConstant()
    if (value === undefined) return undefined
    const folded = this.literal(node.sandstoneCore, value, node.kind)
    // The runner orphan-drains `node` from the flow trail and publishes
    // this replacement, so the chain analysis still sees the folded
    // position.
    return folded
  }

  private tryFoldUnary(node: UnaryOpNode): LiteralNode | undefined {
    if (!LiteralNode.is(node.operand)) return undefined
    const value = node.evaluateAsConstant()
    if (value === undefined) return undefined
    const folded = this.literal(node.sandstoneCore, value, node.kind)
    return folded
  }

  private literal(core: SandstoneCore, value: number, kind: MathKind): LiteralNode {
    return new LiteralNode(
      core,
      kind === 'integer' ? Math.trunc(value) : Math.fround(value),
      kind,
    )
  }
}
