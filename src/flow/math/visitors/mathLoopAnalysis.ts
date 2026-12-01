import type { MathConditionNode } from '../ast/MathConditionNode'
import { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathKind } from '../ast/MathExpressionNode'
import type { MathNode } from '../ast/MathNode'
import { loopIterator } from '../ast/handles'
import {
  AndConditionNode,
  ComparisonConditionNode,
  NotConditionNode,
  OrConditionNode,
} from '../ast/nodes/conditions'
import type { ComparisonOp } from '../ast/nodes/conditions'
import {
  MathFlowClauseNode,
  MathIfNode,
  MathLoopNode,
  MathSwitchNode,
} from '../ast/nodes/control'
import { isNBTNumericOperand, LoopIteratorNode } from '../ast/nodes/leaves'
import { AggregateNode, BinaryOpNode, UnaryOpNode } from '../ast/nodes/operators'
import { ConversionNode } from '../ast/nodes/conversion'
import { ConditionalNode } from '../ast/nodes/conditional'

/**
 * The most iterations a loop may have.
 *
 * The cap is not a speed tradeoff — an unrolled body is always faster
 * than the recursive lowering. It is a SIZE limit: an unrolled body
 * is inlined into the provider tree, and MC parses datapack registry
 * JSON with Gson, which refuses to nest deeper than 255 levels. A
 * provider that breaks the limit does not just fail to parse — the
 * whole registry load fails with it, and the ENTIRE datapack stops
 * reloading.
 *
 * So the loop's iteration count has to be KNOWN at compile time: the
 * body is unrolled that many times, and the compiler refuses to emit
 * a loop it cannot count.
 */
export const MAX_LOOP_ITERATIONS = 100

/**
 * How many iterations the analysis simulates before it decides a
 * conjunct "never fails".
 *
 * The count itself is exact for every loop that fits the limit, so
 * this only decides what to say about a loop that is FAR too long —
 * and it is what separates "the loop never ends" from "the loop runs
 * for a very long time".
 */
const SIMULATED_ITERATIONS = 1000

/**
 * What the static analysis found about a loop.
 */
export interface LoopAnalysis {
  /** How many times the loop's body runs. */
  count: number,
  /** The iterator's value before the first iteration. */
  initial: number,
  /** How much the iterator advances per iteration. */
  step: number,
}

/**
 * The static analysis of a math block's loops.
 *
 * A loop is unrolled — its body is inlined once per iteration — so
 * the compiler has to know how many iterations there are BEFORE it
 * emits anything. That means the loop's iterator and its condition
 * have to be analysable:
 *
 *   - The **starting value** has to be a constant.
 *   - The **step** has to be a constant (the iterator is advanced by a
 *     fixed amount each iteration).
 *   - The **condition** has to hold a static bound — a comparison of
 *     the iterator against a literal.
 *
 * A DYNAMIC bound is fine as long as it is `and`-ed with a static one:
 * the loop stops at whichever fails first, so the static conjunct is
 * what caps the iteration count.
 *
 * The analysis throws when it can't count the loop — that is a
 * compile-time error, not a warning, because an uncountable loop
 * cannot be unrolled.
 *
 * ## How the count is derived
 *
 * The iterator is a `LoopIteratorNode` placeholder, so the analysis
 * binds it to a value and folds the condition against it:
 *
 *     for (0, i => i['<'](100), i => i['+='](1), …)
 *       → 0 < 100 ✓, 1 < 100 ✓, …, 99 < 100 ✓, 100 < 100 ✗
 *       → 100 iterations
 *
 * Each conjunct of the condition is simulated on its own, and the
 * tightest one wins — the loop ends at the first conjunct to fail.
 */
export function analyseLoop(loop: MathLoopNode): LoopAnalysis {
  if (!loop.iterator) {
    throw new Error(
      '_.Math.while: a while loop has no iterator, so the compiler can\'t '
      + 'count its iterations. Use _.Math.for with a condition that bounds '
      + 'the iterator.',
    )
  }

  const initial = staticInitial(loop)
  if (initial === undefined) {
    throw new Error(
      '_.Math.for: the loop\'s starting value isn\'t a constant, so the '
      + 'compiler can\'t count its iterations. Start the loop from a number.',
    )
  }

  const step = staticStep(loop)
  if (step === undefined) {
    throw new Error(
      '_.Math.for: the loop\'s step isn\'t a constant, so the compiler '
      + 'can\'t count its iterations. The iterator has to advance by a fixed '
      + 'amount each iteration — adding a constant to it.',
    )
  }

  const marker = findMarker(loop.condition)
  const { cap, unbounded } = boundedIterations(loop.condition, marker, initial, step)

  if (cap === undefined) {
    if (unbounded) {
      throw new Error(
        '_.Math.for: the loop\'s condition never fails, so the loop would '
        + 'run forever. The condition has to stop holding at some point.',
      )
    }
    throw new Error(
      '_.Math.for: the loop\'s condition has no static bound, so the '
      + 'compiler can\'t count its iterations. The condition has to compare '
      + 'the iterator against a constant — a dynamic bound is fine as long '
      + 'as it is `and`-ed with a static one.',
    )
  }

  if (cap > MAX_LOOP_ITERATIONS) {
    throw new Error(
      `_.Math.for: the loop can run ${cap} iterations, more than the `
      + `${MAX_LOOP_ITERATIONS} allowed.`,
    )
  }

  return { count: cap, initial, step }
}

/**
 * Every loop in the function — including the ones nested in a branch
 * or in another loop.
 *
 * The function's own body only holds the TOP-LEVEL statements, so the
 * walk descends into the branches' and cases' bodies.
 */
function findLoops(fn: MathFunctionNode): MathLoopNode[] {
  const loops: MathLoopNode[] = []

  const walkBody = (body: MathNode[]) => {
    for (const node of body) {
      if (MathLoopNode.is(node)) {
        loops.push(node)
        walkBody(node.body)
        continue
      }
      if (MathIfNode.is(node)) {
        // The chain: the `if` head, then its `elseIf` / `else` clauses.
        let clause: MathFlowClauseNode | undefined = node
        while (clause) {
          walkBody(clause.body)
          clause = clause.nextFlowNode
        }
        continue
      }
      if (MathSwitchNode.is(node)) {
        for (const switchCase of node.staticCases) walkBody(switchCase.body)
        for (const switchCase of node.conditionCases) walkBody(switchCase.body)
        if (node.defaultCase) walkBody(node.defaultCase.body)
      }
    }
  }

  walkBody(fn.body)
  return loops
}

/**
 * The loop's starting value, when it is a constant.
 */
function staticInitial(loop: MathLoopNode): number | undefined {
  const initial = loop.initial
  if (initial === undefined) return undefined
  if (typeof initial === 'number') return initial
  if (isNBTNumericOperand(initial)) return Number(initial.value)
  return initial.node.evaluateAsConstant()
}

/**
 * The loop's step — how much the iterator advances per iteration.
 *
 * The step comes from the user's `iterate` callback, which is opaque
 * JavaScript: the only way to know what it does is to RUN it. It is
 * run once, against a throwaway iterator, and the result has to be an
 * addition of a constant to that iterator — anything else (a
 * multiplication, a dynamic operand) is not a fixed step, and the
 * compiler can't count the loop.
 *
 * So the `iterate` callback has to be a pure function of its
 * argument.
 */
function staticStep(loop: MathLoopNode): number | undefined {
  const iterate = loop.iterate
  if (!iterate) return undefined

  const kind: MathKind = loop.iterator?.kind ?? 'float'
  const { handle: probe, marker: probeMarker } = loopIterator(loop.sandstoneCore, kind)
  const result = iterate(probe)
  if (!result) return undefined

  return additiveStep(result.node, probeMarker)
}

/**
 * The constant a node adds to the iterator, when the node is exactly
 * that.
 *
 *     it['+='](1)      → add(iterator, 1)     → 1
 *     it['+='](1).add(2) → add(add(iterator, 1), 2) → 3
 *     it['-='](1)      → sub(iterator, 1)     → -1
 *     it['*='](2)      → mul(iterator, 2)     → not a fixed step
 */
function additiveStep(node: MathExpressionNode, marker: LoopIteratorNode): number | undefined {
  if (AggregateNode.is(node) && node.op === 'add') {
    let step = 0
    let sawIterator = false
    for (const input of node.inputs) {
      if (input === marker) {
        sawIterator = true
        continue
      }
      const nested = additiveStep(input, marker)
      if (nested !== undefined) {
        step += nested
        sawIterator = true
        continue
      }
      const value = input.evaluateAsConstant()
      if (value === undefined) return undefined
      step += value
    }
    return sawIterator ? step : undefined
  }

  if (BinaryOpNode.is(node) && node.op === 'sub') {
    const [left, right] = node.operands
    if (left !== marker) return undefined
    const value = right.evaluateAsConstant()
    return value === undefined ? undefined : -value
  }

  return undefined
}

/**
 * The iterator placeholder in the condition, when the condition
 * mentions it.
 */
export function findMarker(condition: MathConditionNode): LoopIteratorNode | undefined {
  if (ComparisonConditionNode.is(condition)) {
    return findMarkerInExpression(condition.left) ?? findMarkerInExpression(condition.right)
  }
  if (AndConditionNode.is(condition) || OrConditionNode.is(condition)) {
    for (const sub of condition.body) {
      const found = findMarker(sub)
      if (found) return found
    }
    return undefined
  }
  if (NotConditionNode.is(condition)) return findMarker(condition.condition)
  return undefined
}

/**
 * The iterator placeholder in an expression, when the expression
 * mentions it.
 */
function findMarkerInExpression(node: MathExpressionNode): LoopIteratorNode | undefined {
  if (LoopIteratorNode.is(node)) return node
  if (AggregateNode.is(node)) {
    for (const input of node.inputs) {
      const found = findMarkerInExpression(input)
      if (found) return found
    }
    return undefined
  }
  if (BinaryOpNode.is(node)) {
    for (const operand of node.operands) {
      const found = findMarkerInExpression(operand)
      if (found) return found
    }
    return undefined
  }
  if (UnaryOpNode.is(node)) return findMarkerInExpression(node.operand)
  if (ConversionNode.is(node)) return findMarkerInExpression(node.source)
  if (ConditionalNode.is(node)) {
    return findMarkerInExpression(node.onTrue) ?? findMarkerInExpression(node.onFalse)
  }
  return undefined
}

/**
 * The iterator placeholder among a set of nodes, when they mention
 * it.
 *
 * The loop's body refers to the iterator through the same placeholder
 * the condition does, so the unroll finds it there.
 */
export function findMarkerInNodes(nodes: MathNode[]): LoopIteratorNode | undefined {
  for (const node of nodes) {
    if (!MathExpressionNode.is(node)) continue
    const found = findMarkerInExpression(node)
    if (found) return found
  }
  return undefined
}

/**
 * How many iterations the loop can run — the tightest cap among the
 * condition's conjuncts.
 */
function boundedIterations(
  condition: MathConditionNode,
  marker: LoopIteratorNode | undefined,
  initial: number,
  step: number,
): { cap: number | undefined, unbounded: boolean } {
  let bound: number | undefined
  let unbounded = false
  try {
    for (const conjunct of conjunctsOf(condition)) {
      const cap = capOf(conjunct, marker, initial, step)
      if (cap.kind === 'unbounded') {
        unbounded = true
        continue
      }
      if (cap.kind !== 'cap') continue
      if (bound === undefined || cap.cap < bound) bound = cap.cap
    }
  } finally {
    // The binding is the analysis's own scratch space — the node is
    // not a constant outside it.
    if (marker) marker.boundValue = undefined
  }
  return { cap: bound, unbounded }
}

/**
 * The condition's conjuncts — an `and` is a list of conditions that
 * each have to hold, and the loop ends at the first one to fail.
 *
 * An `or` is NOT split: the loop only ends when EVERY side of the
 * `or` fails, so the sides don't cap it individually.
 */
function conjunctsOf(condition: MathConditionNode): MathConditionNode[] {
  if (!AndConditionNode.is(condition)) return [condition]
  const conjuncts: MathConditionNode[] = []
  for (const sub of condition.body) {
    conjuncts.push(...conjunctsOf(sub))
  }
  return conjuncts
}

/**
 * What a conjunct says about the loop's length.
 *
 *   - `cap` — the conjunct stops holding at that iteration, so the
 *     loop runs at most that many times.
 *   - `unbounded` — the conjunct holds forever; the loop never ends.
 *   - `unknown` — the conjunct's value can't be determined, so it
 *     caps nothing.
 */
type ConjunctCap =
  | { kind: 'cap', cap: number }
  | { kind: 'unbounded' }
  | { kind: 'unknown' }

/**
 * How long a conjunct allows the loop to run.
 *
 * The conjunct is evaluated once per iteration, with the iterator
 * bound to the value it has at that iteration. It stops the loop when
 * it turns false — that iteration is the cap.
 *
 * A conjunct that is not statically determinable (its other side is
 * dynamic) caps nothing: the loop might end earlier for reasons the
 * compiler can't see, but it might not, and the static conjuncts are
 * what the count is based on.
 */
function capOf(
  conjunct: MathConditionNode,
  marker: LoopIteratorNode | undefined,
  initial: number,
  step: number,
): ConjunctCap {
  let value = initial
  for (let iteration = 0; iteration <= SIMULATED_ITERATIONS; iteration++) {
    if (marker) marker.boundValue = value
    const result = conjunct.evaluateConstant()
    if (result === false) return { kind: 'cap', cap: iteration }
    if (result === undefined) return { kind: 'unknown' }
    value += step
  }
  // The conjunct still holds after this many iterations. It either
  // never fails, or it fails so far out that the count doesn't
  // matter — both are errors, but they are different mistakes.
  const never = neverFails(conjunct, marker, initial, step)
  if (never === true) return { kind: 'unbounded' }
  return { kind: 'cap', cap: SIMULATED_ITERATIONS + 1 }
}

/**
 * True when a conjunct holds for EVERY iteration — the loop would
 * never end.
 *
 * `undefined` when it can't be told, which is treated as "it does
 * eventually fail".
 *
 * Only a comparison of the iterator against a constant can be told:
 * the iterator's value is `initial + k * step`, so each operator
 * either fails at some point or never does.
 */
function neverFails(
  conjunct: MathConditionNode,
  marker: LoopIteratorNode | undefined,
  initial: number,
  step: number,
): boolean | undefined {
  if (!marker || !ComparisonConditionNode.is(conjunct)) return undefined

  const leftOffset = linearOffset(conjunct.left, marker)
  const rightOffset = linearOffset(conjunct.right, marker)
  if (leftOffset === undefined && rightOffset === undefined) return undefined

  // The iterator is on one side of the comparison, the constant on the
  // other. The comparison may be written the other way round.
  let op = conjunct.op
  let start: number
  let bound: number
  if (leftOffset !== undefined) {
    const value = conjunct.right.evaluateAsConstant()
    if (value === undefined) return undefined
    start = initial + leftOffset
    bound = value
  } else {
    const value = conjunct.left.evaluateAsConstant()
    if (value === undefined) return undefined
    start = initial + (rightOffset as number)
    bound = value
    op = flipComparison(op)
  }

  if (step === 0) {
    // The iterator never moves, so the comparison never changes.
    return evaluateComparison(op, start, bound)
  }

  if (step > 0) {
    switch (op) {
      case '<':
      case '<=':
      case '==':
        return false
      case '>':
        return start > bound
      case '>=':
        return start >= bound
      case '!=':
        return !hitsExactly(bound - start, step)
    }
  }

  // The iterator counts DOWN.
  switch (op) {
    case '>':
    case '>=':
    case '==':
      return false
    case '<':
      return start < bound
    case '<=':
      return start <= bound
    case '!=':
      return !hitsExactly(start - bound, -step)
  }
}

/**
 * The constant added to the iterator in an expression — `undefined`
 * when the expression is not the iterator plus a constant.
 *
 *     marker          → 0
 *     add(marker, 3)  → 3
 *     add(marker, 1, 2) → 3
 *     mul(marker, 2)  → not a constant offset
 */
function linearOffset(node: MathExpressionNode, marker: LoopIteratorNode): number | undefined {
  if (node === marker) return 0
  if (AggregateNode.is(node) && node.op === 'add') {
    let offset = 0
    let sawIterator = false
    for (const input of node.inputs) {
      if (input === marker) {
        sawIterator = true
        continue
      }
      const nested = linearOffset(input, marker)
      if (nested !== undefined) {
        offset += nested
        sawIterator = true
        continue
      }
      const value = input.evaluateAsConstant()
      if (value === undefined) return undefined
      offset += value
    }
    return sawIterator ? offset : undefined
  }
  return undefined
}

/**
 * True when the iterator lands EXACTLY on a value, in a whole number
 * of steps.
 */
function hitsExactly(difference: number, step: number): boolean {
  if (difference < 0) return false
  const steps = difference / step
  return Number.isInteger(steps)
}

function flipComparison(op: ComparisonOp): ComparisonOp {
  switch (op) {
    case '<': return '>'
    case '<=': return '>='
    case '>': return '<'
    case '>=': return '<='
    default: return op
  }
}

function evaluateComparison(op: ComparisonOp, left: number, right: number): boolean {
  switch (op) {
    case '==': return left === right
    case '!=': return left !== right
    case '<': return left < right
    case '<=': return left <= right
    case '>': return left > right
    case '>=': return left >= right
  }
}