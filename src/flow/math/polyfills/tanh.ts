import type { SandstoneMath } from '../Math'
import type { Float } from '../ast/handles'

/**
 * The hyperbolic tangent, for the Math Block.
 *
 * MC has no `tanh` provider — and no hyperbolic functions at all — so
 * this is a polyfill: the whole algorithm is inlined into the
 * expression tree as ordinary arithmetic and lowers to one nested
 * provider.
 *
 * `tanh(x)` is the sigmoid — it maps the whole line onto `(-1, 1)`,
 * easing into its limits instead of hitting them. That is what makes
 * it useful: a *soft clip*, where a value that would otherwise be
 * capped just rolls off.
 *
 * ## Two regimes
 *
 * The exponential identity `tanh(x) = (E − 1)/(E + 1)` with
 * `E = e^(2x)` is accurate in the middle of the range, and it is the
 * only part that gets the large end right — but it has one failure at
 * each end, and they pull in opposite directions.
 *
 * Near zero it **cancels**: `E` is within a rounding error of 1, and
 * the numerator is the difference of two numbers that are both about
 * 1. The relative error grows as `1/x` — it is fine at `|x| = 1` and
 * hopeless at `|x| = 0.01`.
 *
 * Past `x ≈ 44` it **overflows**: `e^(2x)` leaves the float32 range,
 * and `inf/inf` is `NaN` where the true answer is 1. The exponent is
 * clamped to 88 to stop that — `e^88` is 1.65e38, still finite — and
 * the ratio of a huge `E` is exactly 1 in float32 anyway, which is
 * the right answer.
 *
 * So the small end gets its own approximation, and the two meet at
 * `|x| = 1`, where both are good to about a ulp.
 *
 * ## The small end
 *
 * `tanh(x)/x` is an even function of `x`, so it is a series in
 * `u = x²`, and a Padé approximant of that series fits the range far
 * better than the series itself:
 *
 *   `tanh(x) ≈ x·(1 + u/9 + u²/945) / (1 + 4u/9 + u²/63)`
 *
 * The coefficients come from matching `Q(u)·S(u) − P(u) = O(u⁵)`,
 * where `S(u) = 1 − u/3 + 2u²/15 − …` is the series of `tanh(x)/x`:
 * the `u³` and `u⁴` coefficients of the product have to vanish, and
 * they do — `−17/315 + (4/9)(2/15) − (1/63)(1/3) = 0` and
 * `62/2835 + (4/9)(−17/315) + (1/63)(2/15) = 0` ✓.
 *
 * ## The accuracy
 *
 * Two ulps over the whole range — the same as the `log` polyfill, and
 * a little behind the `atan` one, whose argument never leaves a small
 * interval.
 */

/** `P(u)`'s coefficients, beyond the leading 1. */
const PADE_P1 = 1 / 9
const PADE_P2 = 1 / 945

/** `Q(u)`'s coefficients, beyond the leading 1. */
const PADE_Q1 = 4 / 9
const PADE_Q2 = 1 / 63

/**
 * Where the two branches meet.
 *
 * At `|x| = 1` the Padé is good to about a ulp and so is the
 * exponential — and past 1.5 the Padé starts to go, while the
 * exponential only gets better.
 */
const BOUNDARY = 1

/**
 * The exponent clamp.
 *
 * `e^88` is 1.65e38 — the largest power of `e` that fits in a
 * float32, whose maximum is 3.4e38. The ratio of an `E` that large is
 * exactly 1, which is the right answer for every `x` past 44.
 */
const EXPONENT_LIMIT = 88

export const buildTanh = (math: SandstoneMath, x: Float): Float => {
  // `u = x²`
  const u = math.multiply(x, x)

  // `P(u) = 1 + u/9 + u²/945`
  const numerator = math.add(
    math.float(1),
    math.multiply(u, math.add(
      math.float(PADE_P1),
      math.multiply(u, math.float(PADE_P2)),
    )),
  )

  // `Q(u) = 1 + 4u/9 + u²/63`
  const denominator = math.add(
    math.float(1),
    math.multiply(u, math.add(
      math.float(PADE_Q1),
      math.multiply(u, math.float(PADE_Q2)),
    )),
  )

  // `x·P(u)/Q(u)`
  const series = math.multiply(x, math.divide(numerator, denominator))

  // `E = e^(2x)`, with the exponent clamped so `E` cannot overflow.
  const e = math.exponentiate(
    math.float(Math.E),
    math.min(math.multiply(math.float(2), x), math.float(EXPONENT_LIMIT)),
  )

  // `(E − 1)/(E + 1)`
  const ratio = math.divide(
    math.subtract(e, math.float(1)),
    math.add(e, math.float(1)),
  )

  return math.conditional(
    math.abs(x)['<'](math.float(BOUNDARY)),
    series,
    ratio,
  )
}
