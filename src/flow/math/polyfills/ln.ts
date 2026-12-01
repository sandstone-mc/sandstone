import type { SandstoneMath } from '../Math'
import type { Float } from '../ast/handles'
import {
  LN_ATANH_COEFFICIENTS,
  LN_EXTRACTION_SCALE,
  LN_LN2_HIGH,
  LN_LN2_LOW,
} from './lnConstants'

/**
 * The natural logarithm, for the Math Block.
 *
 * MC has no `ln` number provider, so this is a polyfill: the whole
 * algorithm is inlined into the expression tree as ordinary arithmetic,
 * and the compiler lowers it to one nested provider. Every piece is an
 * existing operator, so nothing here needs a new AST node.
 *
 * `ln(x)` is computed as `e·ln 2 + 2·atanh(z)`:
 *
 *   - `e = round(log2(x))` — the binary exponent. `x` is written as
 *     `m·2^e`, and `e·ln 2` is the part of `ln(x)` that the base-2 part
 *     explains.
 *   - `z = (m - 1) / (m + 1)` — the atanh argument. `ln(m) = 2·atanh(z)`,
 *     and `|z|` stays small, which is what makes the series worth
 *     approximating at all.
 *   - `atanh(z)` has no closed form MC can evaluate, so it comes from a
 *     fitted polynomial.
 *
 * The constants — the extraction's scale, the split of `ln 2`, and the
 * atanh polynomial's coefficients — are computed from stdlib when
 * `lnConstants` is loaded, not written out. See that module for why.
 */

/**
 * The root the extraction takes.
 *
 * `x^(1/1024)` is exact in binary — `1/1024` is a power of two — so the
 * constant carries no rounding of its own.
 */
const EXTRACTION_ROOT = 1 / 1024

/**
 * `ln(x)` — the natural logarithm.
 *
 * ## The order of the final addition
 *
 * The three terms are added as
 *
 *   `(2·atanh(z) + e·ln2Low) + e·ln2High`
 *
 * and NOT as `(e·ln2High + 2·atanh(z)) + e·ln2Low`.
 *
 * The two orders compute the same number in exact arithmetic, and they do
 * not compute the same number in float32. `e·ln2High` is exact, and it is
 * LARGE — up to `88.7` — while the other two terms are small. Adding the
 * small terms together first keeps them in the low bits of a number of
 * magnitude `0.34`, where they survive; adding one of them to the large
 * one first drops its low bits, because a float32 near `88.7` has a
 * spacing of `7.6·10⁻⁶` and cannot hold them at all.
 *
 * Measured over the whole float32 range, the order above gets **91.6%** of
 * the results exactly right (the correctly-rounded float32 of `ln(x)`);
 * the other order gets **76.8%**. Nothing else about the algorithm
 * changes — same constants, same rounding, just a different pairing.
 *
 * The order has to be expressed as the ARGUMENT order of a single
 * `add`. MC's `add` is n-ary and accumulates left to right, and the Math
 * Block flattens a nested `add` into one n-ary node — so
 * `add(high, add(small, tiny))` arrives at MC as `add(high, small, tiny)`,
 * which is the order this note is about avoiding.
 */
export const buildLn = (math: SandstoneMath, x: Float): Float => {
  const { e, m } = buildLnRange(math, x)

  // `2·atanh(z)`, the part of `ln(x)` that `m` explains.
  const atanhPart = buildAtanhSeries(math, m)

  // `(atanhPart + e·ln2Low) + e·ln2High` — see the note above.
  return math.add(
    atanhPart,
    math.multiply(e, math.float(LN_LN2_LOW)),
    math.multiply(e, math.float(LN_LN2_HIGH)),
  )
}

/**
 * The range reduction: `x = m·2^e`.
 *
 * `e` is the binary exponent — an exact integer — and `m` is the
 * mantissa. Both are what `ln` is built on, and `e` is what makes the
 * base-2 logarithm exact: `log2(x) = e + log2(m)`.
 */
export const buildLnRange = (math: SandstoneMath, x: Float): { e: Float, m: Float } => {
  // `e = round(log2(x))`, via `x^(1/1024)` and a tanh-shaped extraction.
  const e = math.round(
    math.multiply(
      math.float(LN_EXTRACTION_SCALE),
      math.subtract(
        math.float(1),
        math.divide(
          math.float(2),
          math.add(math.float(1), math.exponentiate(x, math.float(EXTRACTION_ROOT))),
        ),
      ),
    ),
  )

  return { e, m: buildMantissa(math, x, e) }
}

/**
 * The mantissa, `m = x·2^(−e)`.
 *
 * The two branches are the same expression written two ways, and they are
 * NOT the same number in float32 — because one of them overflows.
 *
 * `2^(−e)` is computed as a float32, and for `e ≤ −128` it is `2^128` or
 * more, which is past the largest float32 (`3.4·10³⁸`): it becomes
 * `Infinity`, `m` becomes `Infinity`, and the whole logarithm becomes
 * `NaN`. That is the bottom of the float32 range — `x < 2⁻¹²⁸` — and the
 * naive form is broken across all of it.
 *
 * Dividing by `2^e` instead has the opposite problem: `2^e` overflows for
 * `e = 128`, the very top of the range.
 *
 * So the two are used where each one is safe. Above 1, `e ≥ 0` and
 * `2^(−e) ≤ 2⁻¹²⁸`, which is a representable subnormal; below 1, `e ≥
 * −149` and `2^e ≥ 2⁻¹⁴⁹`, the smallest subnormal there is. Between them
 * every float32 is covered.
 *
 * The branch that is not taken is still evaluated — MC's `conditional`
 * provider evaluates both arms — but its result is discarded, and an
 * `Infinity` in a discarded arm is harmless.
 */
const buildMantissa = (math: SandstoneMath, x: Float, e: Float): Float => math.conditional(
  x['>='](math.float(1)),
  math.multiply(x, math.exponentiate(math.float(2), math.multiply(e, math.float(-1)))),
  math.divide(x, math.exponentiate(math.float(2), e)),
)

/**
 * `ln(m)` for a mantissa `m` — the atanh series.
 *
 * `z = (m - 1) / (m + 1)` is the atanh argument, and `ln(m) = 2·atanh(z)`.
 *
 * The series is a polynomial in `z²`, fitted over the range `z` actually
 * reaches (see `lnConstants`) by interpolating `(atanh(z) − z)/z³` at the
 * Chebyshev nodes of `(z/L)²`.
 */
export const buildAtanhSeries = (math: SandstoneMath, m: Float): Float => {
  // `z = (m - 1) / (m + 1)`
  const z = math.divide(math.subtract(m, math.float(1)), math.add(m, math.float(1)))

  // `t = z^2`
  const t = math.multiply(z, z)

  // `p = c0 + t·(c1 + t·c2)` — the fitted polynomial, in Horner order.
  const p = math.add(
    math.float(LN_ATANH_COEFFICIENTS[0]),
    math.multiply(t, math.add(
      math.float(LN_ATANH_COEFFICIENTS[1]),
      math.multiply(t, math.float(LN_ATANH_COEFFICIENTS[2])),
    )),
  )

  // `2·z·(1 + t·p)`
  return math.multiply(
    math.float(2),
    z,
    math.add(math.float(1), math.multiply(t, p)),
  )
}
