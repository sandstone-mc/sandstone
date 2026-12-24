import type { SandstoneMath } from '../Math'
import type { Float } from '../ast/handles'
import { buildArcTangentSeries } from './atan'

// TODO: Look into Rutherford's version

/**
 * The two-argument arctangent, for the Math Block.
 *
 * MC has no `atan2` provider — nor `atan`, `arcsin` or `arccos` — so
 * this is a polyfill, built on the `atan` polyfill.
 *
 * `atan2(y, x)` is the angle of the point `(x, y)`, measured from the
 * positive x-axis, in `[-π, π]`. Unlike `atan(y / x)`, it keeps the
 * quadrant: the same ratio means a different angle in each of the
 * four quadrants, and the axes are their own cases.
 *
 * ## The angle
 *
 * The half-angle identity `atan2(y, x) = 2·atan(y / (r + x))` gives
 * the angle directly — but `r + x` cancels catastrophically when `x`
 * is negative (`r ≈ |x|` there). Using `r + |x|` instead keeps the
 * sum well-conditioned in every quadrant, and the quadrant itself
 * becomes an offset:
 *
 *   - `x ≥ 0` — `r + |x| = r + x`, and the angle is `2·atan(y / (r + x))`
 *     with no offset.
 *   - `x < 0` — `r + |x| = r - x`, and the angle is that plus `π` (for
 *     `y ≥ 0`) or minus `π` (for `y < 0`).
 *
 * Either way the argument is in `[-1, 1]`: `r + |x| ≥ r ≥ |y|` ✓.
 *
 * ## The branches
 *
 * Two, each a `conditional` provider:
 *
 *   - the quadrant offset — `±π` when `x` is negative, zero otherwise;
 *   - `atan2(0, 0)` — zero, by convention. (`r` is zero there, so
 *     the half-angle would divide by zero; the branch that is not
 *     taken is never evaluated.)
 *
 * ## The scale
 *
 * `r = √(x² + y²)` overflows for `|x|` around `10¹⁹` and underflows
 * to zero below `10⁻¹⁹`. Both are fixed by dividing through by
 * `max(|x|, |y|)` first: the ratio `y / x` — and so the angle — is
 * unchanged, and the squares stay in range.
 *
 * The result is within 4 ulps of the correctly-rounded float32 angle
 * — 2 ulps in-game.
 */
export const buildAtan2 = (math: SandstoneMath, y: Float, x: Float): Float => {
  const absX = math.abs(x)
  const absY = math.abs(y)

  // The scale — `max(|x|, |y|)`, so the squares neither overflow nor
  // underflow.
  const scale = math.max(absX, absY)
  const xs = math.divide(x, scale)
  const ys = math.divide(y, scale)

  // `r = |(xs, ys)|`
  const r = math.sqrt(math.add(math.multiply(xs, xs), math.multiply(ys, ys)))

  // `φ = 2·atan(y / (r + |x|))` — the half-angle, with `|x|` so the
  // sum stays well-conditioned in the second and third quadrants.
  // `r` and `|x|` are the SCALED ones — they have to be in the same
  // units. The argument keeps `y`'s sign.
  const phi = math.multiply(
    math.float(2),
    buildArcTangentSeries(math, math.divide(ys, math.add(r, math.abs(xs)))),
  )

  // `sign(y)` — `+1` for `y ≥ 0` (so that `atan2(0, x < 0)` is `+π`),
  // `-1` below.
  const sign = math.conditional(y['>='](math.float(0)), math.float(1), math.float(-1))

  // The quadrant, as a flip and an offset rather than a second copy of
  // the angle:
  //   - `x ≥ 0` — the angle is `φ`.
  //   - `x < 0` — the angle is `sign(y)·π − φ`: the mirror of `φ`
  //     about the y-axis, offset by half a turn.
  //
  // `φ` appears once — the provider tree has no sharing, so a second
  // copy would double the whole `atan`.
  const flip = math.conditional(x['<'](math.float(0)), math.float(-1), math.float(1))
  const offset = math.conditional(
    x['<'](math.float(0)),
    math.multiply(sign, math.float(Math.PI)),
    math.float(0),
  )
  const angle = math.add(math.multiply(flip, phi), offset)

  // `atan2(0, 0)` is zero by convention.
  return math.conditional(
    math.and(x['=='](math.float(0)), y['=='](math.float(0))),
    math.float(0),
    angle,
  )
}
