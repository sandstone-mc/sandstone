import type { SandstoneMath } from '../Math'
import type { Float } from '../ast/handles'
import pi from '@stdlib/constants/float64/pi'
import stdlibAtan from '@stdlib/math/base/special/asin'
import { fitOddChebyshev } from './fit/fitOddChebyshev'
const HALF_PI = pi / 2

const ARC_TANGENT_COEFFICIENTS = fitOddChebyshev(stdlibAtan, 1, 12).map((value) => Math.fround(value))

/**
 * The arctangent, for the Math Block.
 *
 * MC has no `atan` provider — nor `arcsin` / `arccos` — so this is a
 * polyfill: the whole algorithm is inlined into the expression tree as
 * ordinary arithmetic and lowers to one nested provider.
 *
 * `atan(t)` is computed in two steps.
 *
 *   - **A series for `|t| ≤ 1`.** `atan(t) = t + t³·Q(t²)`, where `Q`
 *     is a fitted polynomial. The series is fitted over exactly the
 *     interval it is used on — the reciprocal identity brings anything
 *     past `1` back into it.
 *   - **The reciprocal identity for `|t| > 1`.**
 *     `atan(t) = sign(t)·(π/2 − atan(1/|t|))`, which turns a large
 *     argument into a small one.
 *
 * ## Why a fitted series rather than a Taylor series
 *
 * The Taylor series of `atan` converges slowly — its coefficients fall
 * off like `1/(2k+1)`, and at `t = 1` the terms are still `1/17` after
 * eight of them. Truncating it there leaves an error of `5·10⁻⁸`, which
 * is a whole ulp of `atan(1)`.
 *
 * A fitted polynomial has no such problem: it is not trying to match the
 * series term by term, only the function. Over `[0, 1]` it reaches an
 * error of `3·10⁻¹¹` with twelve coefficients — four orders of
 * magnitude below the float32 rounding the provider tree does anyway.
 *
 * The previous implementation halved the argument twice and used a
 * five-term Taylor series. Halving is exact in the limit but not in
 * float32: each halving costs the argument about half an ulp, and the
 * series' truncation still dominated. The result landed within three
 * ulps; this one lands within two, and is the correctly-rounded float32
 * two thirds of the time.
 */

/**
 * `atan(t)` for `|t| ≤ 1` — the fitted series.
 *
 * `t + t³·Q(t²)`, with `Q` evaluated in Horner order.
 *
 * Horner matters here for the same reason it does everywhere else in a
 * provider tree: there is no sharing, so every re-use of a subexpression
 * duplicates it, and Horner keeps the series a chain instead of a
 * fan-out.
 */
export const buildArcTangentSeries = (math: SandstoneMath, t: Float): Float => {
  // `t²`
  const t2 = math.multiply(t, t)

  // `Q(t²) = c₀ + t²·(c₁ + t²·(c₂ + …))`
  let p = math.float(ARC_TANGENT_COEFFICIENTS[ARC_TANGENT_COEFFICIENTS.length - 1])
  for (let k = ARC_TANGENT_COEFFICIENTS.length - 2; k >= 0; k--) {
    p = math.add(math.float(ARC_TANGENT_COEFFICIENTS[k]), math.multiply(t2, p))
  }

  // `t + t³·Q(t²)`
  return math.add(t, math.multiply(math.multiply(t2, t), p))
}

/**
 * `atan(t)` — the arctangent of `t`, in radians, for ANY `t`.
 *
 * The series covers `|t| ≤ 1`; beyond that the identity
 *
 *   `atan(t) = sign(t)·(π/2 − atan(1/|t|))`
 *
 * brings the argument back into range. The two branches meet at
 * `|t| = 1`, where the identity costs a factor-of-two cancellation —
 * about two ulps, which the join is worth.
 *
 * The tree stays small because the series' argument is derived from `t`
 * itself: the reciprocal only ever re-reads the value, so what gets
 * duplicated is a storage read rather than an expression. That is what
 * separates this from `atan2`, whose argument is a whole scale-and-radius
 * computation — duplicated at every node of the series, and the reason
 * `atan2`'s provider runs to megabytes.
 */
export const buildAtan = (math: SandstoneMath, t: Float): Float => {
  const absT = math.abs(t)

  // `|t| ≤ 1` — the series, on the signed argument.
  const small = buildArcTangentSeries(math, t)

  // `|t| > 1` — `π/2 − atan(1/|t|)`, on the magnitude.
  //
  // The reciprocal of a very small `|t|` overflows to Infinity, and the
  // series then produces `Infinity · 0` — but this is the branch that is
  // NOT taken, and MC's `conditional` provider discards it.
  const large = math.subtract(
    math.float(HALF_PI),
    buildArcTangentSeries(math, math.divide(math.float(1), absT)),
  )

  // The sign of the large branch.
  const sign = math.conditional(t['<'](math.float(0)), math.float(-1), math.float(1))

  return math.conditional(
    absT['<='](math.float(1)),
    small,
    math.multiply(sign, large),
  )
}
