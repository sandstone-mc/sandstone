import type { SandstoneMath } from '../Math'
import type { Float } from '../ast/handles'
import pi from '@stdlib/constants/float64/pi'
import stdlibAsin from '@stdlib/math/base/special/asin'
import { fitOddChebyshev } from './fit/fitOddChebyshev'
const PI = pi
const HALF_PI = pi / 2

/**
 * The coefficients of the arc-sine series:
 * `asin(x) ≈ x + x³·(c₀ + c₁x² + … + c₅x¹⁰)`.
 *
 * The series is fitted over `[0, 0.5]`, because that is where it is used: the
 * arc-sine reduces anything past `0.5` to the complement, and the
 * complement's argument is `√(0.5·(1−|x|))`, which is at most `0.5` as well.
 * So one series serves both branches.
 *
 * Six coefficients put the peak truncation error at `5·10⁻¹⁰` — far below the
 * float32 rounding the provider tree does anyway.
 */
const ARC_SINE_COEFFICIENTS = fitOddChebyshev(stdlibAsin, 0.5, 6).map((value) => Math.fround(value))

/**
 * The inverse sine and inverse cosine, for the Math Block.
 *
 * MC has no `arcsin` / `arccos` provider — nor `atan` — so these are
 * polyfills: the whole algorithm is inlined into the expression tree as
 * ordinary arithmetic and lowers to one nested provider.
 *
 * ## The reduction
 *
 * Both come from one series,
 *
 *   `asin(x) = x + x³·P(x²)`
 *
 * fitted over `[0, 0.5]` and used two ways.
 *
 * For `|x| ≤ 0.5` it is the answer directly.
 *
 * For `|x| > 0.5` the complement is used instead. With
 * `s = √(0.5·(1−|x|))` — which is at most `0.5`, so the same series
 * serves — the half-angle identity gives
 *
 *   `asin(x) = sign(x)·(π/2 − 2·asin(s))`
 *
 * and the arc-cosine, which is its complement, follows:
 *
 *   `acos(x) = 2·asin(s)` for `x ≥ 0`, and `π − 2·asin(s)` for `x < 0`.
 *
 * ## Why the complement, and not a wider series
 *
 * The complement is what makes the arc-sine accurate near its limits.
 *
 * Taken directly, `asin(x)` near `x = 1` is a difference of two nearly
 * equal numbers: the angle is `π/2` minus something small, and the
 * something small has to be computed to full relative accuracy for the
 * difference to be right. Going through `s = √(0.5·(1−|x|))` computes
 * that small quantity directly — and `1 − |x|` is EXACT for `|x| ≥ 0.5`,
 * by Sterbenz's lemma, so the square root inherits that exactness.
 *
 * The alternative — one series over the whole `[-1, 1]` — would have to
 * resolve the arc-sine's square-root singularity at `±1` with a
 * polynomial, which it cannot do without a large number of terms.
 *
 * The `π/2` the complement is taken against is a float32, and that is
 * the floor under the accuracy here: it carries a bias of `4.4·10⁻⁸`,
 * about a third of an ulp of the result.
 */

/**
 * `asin(x)` — the angle in `[-π/2, π/2]` whose sine is `x`.
 */
export const buildArcSine = (math: SandstoneMath, x: Float): Float => {
  const absX = math.abs(x)

  // `|x| ≤ 0.5` — the series, straight.
  const small = buildArcSineSeries(math, x)

  // `|x| > 0.5` — the complement.
  //
  // `s = √(0.5·(1 − |x|))`
  const s = math.sqrt(math.multiply(
    math.float(0.5),
    math.subtract(math.float(1), absX),
  ))

  const large = math.multiply(
    // `sign(x)`
    math.conditional(x['<'](math.float(0)), math.float(-1), math.float(1)),
    // `π/2 − 2·asin(s)`
    math.subtract(
      math.float(HALF_PI),
      math.multiply(math.float(2), buildArcSineSeries(math, s)),
    ),
  )

  return math.conditional(absX['<='](math.float(0.5)), small, large)
}

/**
 * `acos(x)` — the angle in `[0, π]` whose cosine is `x`.
 */
export const buildArcCosine = (math: SandstoneMath, x: Float): Float => {
  const absX = math.abs(x)

  // `|x| ≤ 0.5` — the complement of the series.
  const small = math.subtract(math.float(HALF_PI), buildArcSineSeries(math, x))

  // `|x| > 0.5` — the series at the complement's argument.
  //
  // `s = √(0.5·(1 − |x|))`
  const s = math.sqrt(math.multiply(
    math.float(0.5),
    math.subtract(math.float(1), absX),
  ))

  // `2·asin(s)` — the angle for `|x|`, before the quadrant is applied.
  const half = math.multiply(math.float(2), buildArcSineSeries(math, s))

  // `x ≥ 0` — the angle is `half`.
  // `x < 0`  — the angle is `π − half`.
  const large = math.conditional(
    x['>='](math.float(0)),
    half,
    math.subtract(math.float(PI), half),
  )

  return math.conditional(absX['<='](math.float(0.5)), small, large)
}

/**
 * `asin(t)` for `|t| ≤ 0.5` — the fitted series.
 *
 * `t + t³·P(t²)`, with `P` evaluated in Horner order.
 *
 * Horner matters here for the same reason it does everywhere else in a
 * provider tree: there is no sharing, so every re-use of a subexpression
 * duplicates it, and Horner keeps the series a chain instead of a
 * fan-out.
 */
const buildArcSineSeries = (math: SandstoneMath, t: Float): Float => {
  // `t²`
  const t2 = math.multiply(t, t)

  // `P(t²) = c₀ + t²·(c₁ + t²·(c₂ + …))`
  let p = math.float(ARC_SINE_COEFFICIENTS[ARC_SINE_COEFFICIENTS.length - 1])
  for (let k = ARC_SINE_COEFFICIENTS.length - 2; k >= 0; k--) {
    p = math.add(math.float(ARC_SINE_COEFFICIENTS[k]), math.multiply(t2, p))
  }

  // `t + t³·P(t²)`
  return math.add(t, math.multiply(math.multiply(t2, t), p))
}
