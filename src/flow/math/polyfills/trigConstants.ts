import stdlibAsin from '@stdlib/math/base/special/asin'
import stdlibAcos from '@stdlib/math/base/special/acos'
import stdlibAtan from '@stdlib/math/base/special/atan'
import { fitOddChebyshev } from './fit/fitOddChebyshev'

/**
 * The constants the arc-trig polyfills need.
 *
 * As with the logarithm's, they are COMPUTED when this module is loaded
 * rather than written out: the reference functions are stdlib's, which are
 * correctly rounded to within half an ulp of a double — the accuracy
 * MATLAB's `asin`, `acos` and `atan` have — and the coefficients that come
 * out of the fit become the provider tree's constants.
 *
 * The fit is Rutherford's: `(f(x) − x)/x³` is interpolated in powers of
 * `(x/L)²` at the Chebyshev nodes of that scaled variable, which keeps
 * `x = 0` out of the division and lands within a few percent of the
 * minimax approximation.
 */

/** The float32 rounding, which is what the provider tree actually does. */
const f = Math.fround

/**
 * `π/2`, the angle the arc-sine and arc-tangent approach.
 *
 * It is the nearest float32 to the true `π/2`, and that is as good as it
 * gets: the constant is a float32, so it carries a bias of `4.4·10⁻⁸` —
 * about a third of an ulp of the result — and no arrangement of the
 * arithmetic can undo it. It is the floor under the accuracy of the
 * arc-sine and arc-tangent near their limits.
 */
export const HALF_PI = f(stdlibAsin(1))

/** `π`, the half-turn the arc-cosine reaches. */
export const PI = f(stdlibAcos(-1))

/**
 * The coefficients of the arc-sine series:
 * `asin(x) ≈ x + x³·(c₀ + c₁x² + … + c₅x¹⁰)`.
 *
 * The series is fitted over `[0, 0.5]`, because that is where it is
 * used: the arc-sine reduces anything past `0.5` to the complement, and
 * the complement's argument is `√(0.5·(1−|x|))`, which is at most `0.5`
 * as well. So one series serves both branches.
 *
 * Six coefficients put the peak truncation error at `5·10⁻¹⁰` — far
 * below the float32 rounding the provider tree does anyway.
 */
export const ARC_SINE_COEFFICIENTS = fitOddChebyshev(stdlibAsin, 0.5, 6).map((value) => f(value))

/**
 * The coefficients of the arc-tangent series:
 * `atan(x) ≈ x + x³·(c₀ + c₁x² + … + c₁₁x²²)`.
 *
 * The series is fitted over `[0, 1]`, which is where it is used: the
 * arc-tangent reduces anything past `1` by the reciprocal identity.
 *
 * Twelve coefficients put the peak truncation error at `3·10⁻¹¹`. With
 * eight — Rutherford's count — it is `5·10⁻⁸`, which is a whole ulp of
 * `atan(1)`, and the results are correspondingly less often the
 * correctly-rounded one.
 */
export const ARC_TANGENT_COEFFICIENTS = fitOddChebyshev(stdlibAtan, 1, 12).map((value) => f(value))
