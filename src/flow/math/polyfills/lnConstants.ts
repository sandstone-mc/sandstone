import stdlibAtanh from '@stdlib/math/base/special/atanh'
import stdlibLn from '@stdlib/math/base/special/ln'
import { fitOddChebyshev } from './fit/fitOddChebyshev'

/**
 * The constants the natural logarithm polyfill needs.
 *
 * They are COMPUTED when this module is loaded, not written out. The
 * reference function is stdlib's, which is correctly rounded to within half
 * an ulp of a double — the same accuracy MATLAB's `atanh` and `ln` have —
 * and the coefficients that come out of the fit become the provider tree's
 * constants.
 *
 * Computing them rather than baking them means the constants cannot drift
 * away from the algorithm they belong to: change the reduction, and the
 * fit follows.
 *
 * The cost is a single 3×3 linear solve — about a microsecond — so there
 * is nothing to be gained by baking them, and something to be lost.
 */

/** The float32 rounding, which is what the provider tree actually does. */
const f = Math.fround

/**
 * The largest `|z|` the range reduction can produce.
 *
 * The reduction is `z = (m − 1)/(m + 1)` with `m = x·2^(−e)`, so `|z|` is
 * fixed by how far `e` is from `log2(x)`.
 *
 * When the extraction is exact, `e = round(log2 x)` and `m` lands in
 * `[1/√2, √2)`, which bounds `|z|` by `(√2−1)/(√2+1) = 3 − 2√2 ≈ 0.1716`.
 *
 * But the extraction is not exact. It computes
 *
 *   `estimate = (2048/ln 2)·tanh(ln(x)/2048)`
 *
 * and `tanh(w) = w − w³/3 + …`, so it drifts from `log2(x)` by
 *
 *   `drift = (2048/ln 2)·(tanh(w) − w)`,  `w = ln(x)/2048`.
 *
 * The float32 range reaches `|ln(x)| ≤ 103.97`, hence `|w| ≤ 0.05077`, and
 * `|tanh(w) − w| ≤ |w|³/3` gives `|drift| ≤ 0.1289`.
 *
 * A drift that pushes `round` over a boundary makes `e` wrong by one —
 * which the logarithm cancels out, because `m` and `e` are wrong together
 * — but it does push `m` to `2^u` with `u` within `0.1289` of a half, so
 * `m` reaches `2^(0.5 + 0.1289) = 1.5489` and `|z|` reaches
 * `(1.5489 − 1)/(1.5489 + 1) ≈ 0.2155`.
 *
 * So the series has to be good out to `0.2155`, not `0.1716`. Measured
 * over every float32, the largest `|z|` the reduction actually produces is
 * `0.20755` — inside the bound, as it should be.
 */
const ATANH_ARGUMENT_BOUND = 0.2155

/**
 * The coefficients of the atanh series:
 * `atanh(z) ≈ z + z³·(c₀ + c₁z² + c₂z⁴)`.
 *
 * The fit is Rutherford's: `(atanh(z) − z)/z³` is interpolated in powers of
 * `(z/L)²` at the Chebyshev nodes of that scaled variable. It is a single
 * linear solve with nothing to converge, which matters here — the error of
 * the fit is forced to zero at `z = 0`, which makes a minimax exchange
 * degenerate on this problem and its peak picking sensitive to
 * double-precision noise.
 *
 * Three terms is enough: the peak truncation error is around `4·10⁻⁹`,
 * three orders of magnitude below the float32 rounding the provider tree
 * does anyway. A true minimax fit of the same problem lands within a few
 * percent of that, and the provider tree cannot tell the difference — both
 * reach the same one-ulp accuracy end to end.
 */
const fitAtanhCoefficients = (): number[] => {
  const coefficients = fitOddChebyshev(stdlibAtanh, ATANH_ARGUMENT_BOUND, 3)

  if (coefficients.length !== 3) {
    throw new Error('sandstone: the atanh fit produced the wrong number of coefficients')
  }

  return coefficients.map((value) => f(value))
}

/**
 * `ln 2`, split so that `e · ln2High` is exact in float32.
 *
 * `ln2High` is `ln 2` truncated to fifteen fractional bits — `22713/2¹⁵` —
 * and `e · 22713 < 2²⁴` for every exponent the reduction can produce, so
 * the product carries no rounding of its own. `ln2Low` carries the rest.
 */
const splitLn2 = (): { ln2High: number, ln2Low: number } => {
  const ln2 = stdlibLn(2)
  const ln2High = Math.trunc(f(ln2) * 2 ** 15) / 2 ** 15
  return { ln2High, ln2Low: f(ln2 - ln2High) }
}

const { ln2High, ln2Low } = splitLn2()

/**
 * The scale that turns the extraction into `log2(x)`.
 *
 * The extraction is `scale · (1 − 2/(1 + x^(1/1024)))`, which equals
 * `(2048/ln 2)·tanh(ln(x)/2048)` — a close approximation of `log2(x)`
 * across the whole float32 range.
 */
export const LN_EXTRACTION_SCALE = 2048 / stdlibLn(2)

/** `ln 2`, truncated to fifteen fractional bits. */
export const LN_LN2_HIGH = ln2High

/** The remainder of `ln 2`, the part `LN_LN2_HIGH` cannot hold. */
export const LN_LN2_LOW = ln2Low

/** `ln 2` itself, to the accuracy the two halves together carry. */
export const LN_LN2 = ln2High + ln2Low

/** The coefficients of the atanh series. */
export const LN_ATANH_COEFFICIENTS = fitAtanhCoefficients()
