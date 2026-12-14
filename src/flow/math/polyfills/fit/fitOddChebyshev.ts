/**
 * Fitting the polyfills' series.
 *
 * The Math Block's polyfills approximate a function by a polynomial, and
 * the quality of that polynomial decides the accuracy of the whole
 * provider tree. The fit here is the one Rutherford's Functions uses:
 *
 *   - the function is written as `f(z) = z + z³·Q(z²)` — the `z³` factor
 *     is what keeps `z = 0` out of the division, and it is what makes the
 *     series odd;
 *   - `(f(z) − z)/z³` is interpolated in powers of `s = (z/L)²` at the
 *     Chebyshev nodes of that scaled variable.
 *
 * The nodes are taken in the SCALED variable, `z = L·√s`, so none of them
 * is zero and the division is always well posed.
 *
 * This lands within a few percent of the minimax approximation — the
 * coefficients that minimise the peak error rather than interpolating —
 * and it is a single linear solve with nothing to converge. The
 * difference is far below the float32 rounding the provider tree does
 * anyway, so the minimax's extra machinery would buy nothing measurable.
 */

/**
 * Solve a dense square system by Gaussian elimination with partial
 * pivoting.
 *
 * Returns `null` when the matrix is singular to working precision.
 */
export const solveDense = (matrix: number[][], rhs: number[]): number[] | null => {
  const n = rhs.length
  const rows = matrix.map((row, i) => [...row, rhs[i]])

  for (let col = 0; col < n; col++) {
    // Partial pivoting — the largest pivot in the column.
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row
    }
    if (Math.abs(rows[pivot][col]) < 1e-300) return null
    if (pivot !== col) {
      const swap = rows[pivot]
      rows[pivot] = rows[col]
      rows[col] = swap
    }

    const head = rows[col][col]
    for (let j = col; j <= n; j++) rows[col][j] /= head

    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = rows[row][col]
      if (factor === 0) continue
      for (let j = col; j <= n; j++) rows[row][j] -= factor * rows[col][j]
    }
  }

  return rows.map((row) => row[n])
}

/**
 * Fit `f(z) = z + z³·Q(z²)` over `[0, L]`, by interpolating
 * `(f(z) − z)/z³` in powers of `s = (z/L)²` at the Chebyshev nodes of
 * that scaled variable.
 *
 * The result is `count` coefficients `cₖ`, where `cₖ` multiplies `z^(2k)` in
 * `Q` — so `Q(z²) = c₀ + c₁z² + c₂z⁴ + …`.
 *
 * The `f` given here is the function being approximated, and `L` is the
 * interval the series is actually USED on — which is not the function's
 * whole domain. The logarithm's atanh series, for instance, is used on
 * `[0, 0.2155]` and no further, because the range reduction keeps the
 * argument there.
 */
export const fitOddChebyshev = (
  f: (z: number) => number,
  L: number,
  count: number,
): number[] => {
  // The Chebyshev nodes of [0, 1] in the scaled variable.
  const s: number[] = []
  const z: number[] = []
  for (let j = 1; j <= count; j++) {
    const sj = (1 + Math.cos(((2 * j - 1) * Math.PI) / (2 * count))) / 2
    s.push(sj)
    z.push(L * Math.sqrt(sj))
  }

  // `(f(z) − z)/z³` at each node — the function `Q` is fitted to.
  const rhs = z.map((zi) => (f(zi) - zi) / (zi * zi * zi))

  // A Vandermonde system in `s`.
  const matrix = s.map((sj) => {
    const row: number[] = []
    for (let k = 0; k < count; k++) row.push(sj ** k)
    return row
  })

  const a = solveDense(matrix, rhs)
  if (!a) throw new Error('sandstone: the odd Chebyshev fit is singular')

  // Back from powers of `s` to powers of `z²`.
  return a.map((ak, k) => ak / L ** (2 * k))
}
