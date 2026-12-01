import type { SandstoneMath } from '../Math'
import type { Float } from '../ast/handles'
import type { NBTNumericOperand } from '../ast/nodes/leaves'
import { isNBTNumericOperand } from '../ast/nodes/leaves'
import { buildAtanhSeries, buildLn, buildLnRange } from './ln'
import { LN_LN2 } from './lnConstants'

/**
 * The base's value when it is a compile-time constant, `undefined` when
 * it has to be read at runtime.
 *
 * A handle wrapping a literal is a constant too — `math.float(2)` is,
 * `math.float(someStoragePath)` is not. `evaluateAsConstant` is the
 * AST's own notion of "known at compile time": it walks a subtree of
 * literals and operators and gives up as soon as it meets something
 * read at runtime.
 */
export const staticBaseValue = (
  base: number | Float | NBTNumericOperand,
): number | undefined => {
  if (typeof base === 'number') return base
  if (isNBTNumericOperand(base)) return base.value
  return base.node.evaluateAsConstant()
}

/**
 * The logarithm, in an arbitrary base.
 *
 * MC has no `log` number provider, so this is a polyfill, built on the
 * `ln` polyfill: `log_b(x) = ln(x) / ln(b)`.
 *
 * Two shapes, depending on what the base is:
 *
 *   - A **static** base — a literal — folds `ln(b)` away at compile
 *     time, leaving one `ln` in the tree.
 *   - A **dynamic** base — a value read at runtime — needs its own
 *     `ln`, so the tree carries two.
 *
 * Base 2 is the exception: it gets the range reduction, because the
 * binary exponent `e` is an exact integer and `log2(x) = e + log2(m)`
 * is therefore exact in its integer part. The plain `ln(x) / ln(2)`
 * divides a large `ln(x)` whose absolute error scales with `|ln x|`,
 * which is the one place the base-2 form is meaningfully better.
 */

/**
 * `log(x, base)` — the plain form, `ln(x) / ln(base)`.
 *
 * With a literal base, `ln(base)` folds to a constant; with a runtime
 * base it is a second `ln` tree.
 *
 * The division EXTENDS the numerator's chain (`numerator.divide(...)`)
 * rather than starting a fresh one (`math.divide(a, b)`). A fresh
 * handle is a chain root of its own, and the returned value of such a
 * chain is what the chain analysis can't resolve — the returned
 * expression would be lost when the block collapses into a single
 * provider.
 */
export const buildLog = (math: SandstoneMath, x: Float, base: Float): Float => {
  const numerator = buildLn(math, x)
  numerator.divide(buildLn(math, base))
  return numerator
}

/**
 * `log(x)` with the default base — ten.
 *
 * `ln(10)` is a compile-time constant, so the tree carries one `ln`.
 */
export const buildLog10 = (math: SandstoneMath, x: Float): Float =>
  buildLog(math, x, math.float(10))

/**
 * `log2(x)` — the range-reduction form.
 *
 * `x = m·2^e` with `e` an exact integer, so `log2(x) = e + ln(m)/ln 2`
 * keeps the integer part exact and only the small `ln(m)` term carries
 * an error.
 */
export const buildLog2 = (math: SandstoneMath, x: Float): Float => {
  const { e, m } = buildLnRange(math, x)

  // `log2(x) = e + ln(m)/ln(2)`
  return math.add(e, math.divide(buildAtanhSeries(math, m), math.float(LN_LN2)))
}
