import type { MathNode } from '../ast/MathNode'
import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import { AggregateNode, BinaryOpNode } from '../ast/nodes/operators'
import { MathVisitor } from './MathVisitor'

const FLATTENABLE_AGGREGATE_OPS = new Set<string>(['add', 'mul', 'min', 'max'])
type ChainAbsorber = {
  rhsOp: 'add' | 'mul'
}
const BINARY_CHAIN_ABSORBERS: Record<string, ChainAbsorber> = {
  sub: { rhsOp: 'add' },
  div: { rhsOp: 'mul' },
  pow: { rhsOp: 'mul' },
}

export class FlattenExpressionChainVisitor extends MathVisitor {
  readonly orphans: Array<AggregateNode | BinaryOpNode> = []

  override visitAggregateNode(node: AggregateNode): MathNode {
    if (!FLATTENABLE_AGGREGATE_OPS.has(node.op)) {
      // Not a known-flattenable aggregate (e.g. `length`, `avg`).
      // `avg` would be tempting (commutative) but isn't truly
      // associative: avg(avg(a, b), c) ≠ avg(a, b, c) when the
      // inner set's cardinality isn't 2. Bail out — leave for a
      // future visitor pass if MC adds n-ary `avg` support.
      return super.visitAggregateNode(node)
    }

    // Step 1: flatten any direct nested aggregates of the SAME op.
    // `[[a, b], c]` → `[a, b, c]`. Same-op check ensures the
    // algebraic identity holds; only-flattenable-ops gate ensures
    // the MC provider accepts the result.
    const innerAbsorbed: AggregateNode[] = []
    const flatInputs: MathExpressionNode[] = []
    for (const input of node.inputs) {
      if (
        AggregateNode.is(input) &&
        input.op === node.op &&
        FLATTENABLE_AGGREGATE_OPS.has(input.op)
      ) {
        flatInputs.push(...input.inputs)
        innerAbsorbed.push(input)
      } else {
        flatInputs.push(input)
      }
    }

    // Step 2: recurse into each flattened input. `this.visit(input)`
    // dispatches by concrete type; nested aggregates further down
    // get flattened in the same pass via recursion. Non-aggregate
    // inputs recurse normally (e.g. a nested BinOp inside the
    // aggregate still gets visited for any deeper transform
    // passes — including `visitBinaryOpNode` below for sub/div
    // chains).
    const newInputs = flatInputs.map((i) => this.visit(i) as MathExpressionNode)

    if (
      innerAbsorbed.length === 0 &&
      newInputs.every((n, i) => n === flatInputs[i])
    ) {
      return node
    }

    node.inputs = newInputs
    this.orphans.push(...innerAbsorbed)
    return node
  }

  override visitBinaryOpNode(node: BinaryOpNode): MathNode {
    const absorber = BINARY_CHAIN_ABSORBERS[node.op]
    if (!absorber) {
      // No safe chain form for this op (`mod`, `pow`, ...). Just
      // recurse into operands normally — they might still be
      // aggregate chains that this visitor can flatten.
      return super.visitBinaryOpNode(node)
    }

    // Recurse first so deeper chains get fully resolved before we
    // check for the LHS-extending pattern. `super.visitBinaryOpNode`
    // recurses into both operands via `visit`; doing the same here
    // manually lets us inspect the visited operands.
    const newLhs = this.visit(node.operands[0]) as MathExpressionNode
    const newRhs = this.visit(node.operands[1]) as MathExpressionNode

    // LHS-extending chain: `binop(binop(a, b), c)` → `binop(a, combine(b, c))`.
    // `combine` is `add` for `sub`, `mul` for `div` — the algebraic
    // identity `sub(a, b) - c = a - (b + c)` (and the div analogue).
    //
    // Only valid in the INTEGER kind. Integer subtraction/division are exact
    // (mod overflow), but float32 arithmetic is not associative: rewriting
    // `(x − a) − b` as `x − (a + b)` changes the rounding, and can destroy an
    // ordered split that deliberately subtracts the two terms in sequence.
    //
    // RHS-extending chains like `binop(a, binop(b, c))` are NOT
    // safe to transform — `a - (b - c) ≠ a - b - c` — so we only
    // match LHS patterns.
    if (
      node.kind === 'integer' &&
      BinaryOpNode.is(newLhs) &&
      newLhs.op === node.op
    ) {
      const innerLhs = newLhs.operands[0]
      const innerRhs = newLhs.operands[1]
      // Build the absorbing node: `combine(innerRhs, newRhs)` —
      // also recurse into its operands so any nested chains there
      // get flattened in the same pass. The absorbing op is ALWAYS
      // an `add` or `mul` aggregate (per `BINARY_CHAIN_ABSORBERS`
      // above), and MC's `add` / `mul` providers are aggregate-only
      // (`{type, inputs: [...]}` — no binary `{left, right}` shape
      // exists for these ops in the JSON spec). Using a `BinaryOpNode`
      // here would create a shape the compiler can't emit; using
      // `AggregateNode` keeps the flattened AST serializable.
      const absorbedRhs = new AggregateNode(
        node.sandstoneCore,
        absorber.rhsOp,
        [this.visit(innerRhs) as MathExpressionNode, this.visit(newRhs) as MathExpressionNode],
        // Kind follows the operands — both innerRhs and newRhs share
        // kind (operator kind is per-side; the compiler will widen
        // via `from_int` if needed).
        innerRhs.kind,
      )
      // Outer survives; its operands become [innerLhs, absorbedRhs].
      node.operands[0] = innerLhs
      node.operands[1] = absorbedRhs
      this.orphans.push(newLhs)
      return node
    }

    if (
      newLhs === node.operands[0] &&
      newRhs === node.operands[1]
    ) {
      return node
    }
    node.operands[0] = newLhs
    node.operands[1] = newRhs
    return node
  }
}

export function runFlattenExpressionChainVisitor(
  fn: MathFunctionNode,
): MathFunctionNode {
  const visitor = new FlattenExpressionChainVisitor()
  for (const node of fn.allNodes) {
    if (AggregateNode.is(node)) {
      visitor.visit(node)
    } else if (BinaryOpNode.is(node)) {
      visitor.visit(node)
    }
  }
  if (visitor.orphans.length > 0) {
    const orphanSet = new Set(visitor.orphans)
    fn.allNodes = fn.allNodes.filter((n) => !orphanSet.has(n as never))
  }
  return fn
}
