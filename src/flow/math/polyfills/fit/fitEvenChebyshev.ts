import { solveDense } from './fitOddChebyshev'

/**
 * Fit an EVEN function.
 *
 * `fitOddChebyshev` handles `f(z) = z + z³·Q(z²)`; this is its even sibling.
 * `f(x)` is interpolated as a polynomial in `x²` at the Chebyshev nodes of the
 * scaled variable `(x/L)²`, giving
 *
 *   `f(x) ≈ c₀ + c₁x² + c₂x⁴ + …`
 *
 * The nodes are taken in the SCALED variable, so `x = 0` is never a node and
 * the interpolation stays well conditioned. Like the odd fit, it lands within a
 * few percent of minimax — far below the float32 rounding the provider tree
 * does anyway.
 */
export const fitEvenChebyshev = (
  f: (x: number) => number,
  L: number,
  count: number,
): number[] => {
  // The Chebyshev nodes of [0, 1] in the scaled variable, `u = (x/L)²`.
  const u: number[] = []
  const x: number[] = []
  for (let j = 1; j <= count; j++) {
    const uj = (1 + Math.cos(((2 * j - 1) * Math.PI) / (2 * count))) / 2
    u.push(uj)
    x.push(L * Math.sqrt(uj))
  }

  // A Vandermonde system in `u`.
  const rhs = x.map((xi) => f(xi))
  const matrix = u.map((uj) => {
    const row: number[] = []
    for (let k = 0; k < count; k++) row.push(uj ** k)
    return row
  })

  const a = solveDense(matrix, rhs)
  if (!a) throw new Error('sandstone: the even Chebyshev fit is singular')

  // Back from powers of `u = (x/L)²` to powers of `x²`.
  return a.map((ak, k) => ak / L ** (2 * k))
}
