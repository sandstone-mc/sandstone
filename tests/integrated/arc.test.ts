import { expect } from 'bun:test'
import { test } from './__setup'
import { Float, Integer, NBT } from '../../dist/exports/index.js'
import chalk from 'chalk-template'

/**
 * The inverse sine, inverse cosine and sign, in-game.
 *
 * `arcSine` and `arcCosine` are polyfills — MC has no provider for
 * either — so they are the half-angle identity evaluated by the `atan`
 * polyfill. The cases below are the ones that break a naive
 * implementation: the endpoints (`±1`), where `1 − x²` cancels, and the
 * sign change, where the quadrant moves.
 *
 * `sign` is a conditional, so it is exact.
 */

/** A case for `arcSine` / `arcCosine`. */
type ArcCase = {
  /** A short name — becomes the test's description. */
  name: string
  /** The ratio. */
  value: number
  /** What this case exercises. */
  note: string
}

const ARC_CASES: ArcCase[] = [
  { name: 'Zero', value: 0, note: 'the origin of both' },
  { name: 'PositiveHalf', value: 0.5, note: 'π/6 and π/3' },
  { name: 'NegativeHalf', value: -0.5, note: 'the other side' },
  { name: 'One', value: 1, note: 'π/2 and 0 — where 1 − x² cancels' },
  { name: 'NegativeOne', value: -1, note: '−π/2 and π' },
  { name: 'RootTwo', value: Math.SQRT1_2, note: 'π/4 and π/4' },
  { name: 'NearOne', value: 0.999999, note: 'the cancellation, at full strength' },
  { name: 'NearNegativeOne', value: -0.999999, note: 'the cancellation, and the quadrant' },
  { name: 'Tiny', value: 1e-6, note: 'a small angle' },
]

/** A case for `sign`. */
type SignCase = {
  /** A short name — becomes the test's description. */
  name: string
  /** The value. */
  value: number
  /** What this case exercises. */
  note: string
}

const SIGN_CASES: SignCase[] = [
  { name: 'Positive', value: 2.5, note: '+1' },
  { name: 'Negative', value: -2.5, note: '−1' },
  { name: 'Zero', value: 0, note: '0 — neither positive nor negative' },
  { name: 'Tiny', value: 1e-30, note: 'a denormal, but positive' },
]

const f = Math.fround

/**
 * The tolerance of the arc functions, in ulps of the expected value.
 *
 * The polyfills are fitted polynomials, so what is left is the float32
 * rounding of the series and of the arithmetic around it: 2 ulps at the
 * worst in simulation, over a sweep of 60,000-odd points — the arc-cosine
 * manages 1. The tolerance leaves room for the difference between the
 * simulation and the server.
 */
const ARC_TOLERANCE_ULPS = 4

/** The float32 spacing at `value`. */
const ulp = (value: number): number => {
  if (value === 0) return f(Number.MIN_VALUE)
  const exponent = Math.floor(Math.log2(Math.abs(value)))
  return f(2 ** (exponent - 23))
}

console.log(chalk`{blue [test]} Registered ${(ARC_CASES.length * 2 + SIGN_CASES.length + 1)} Tests`)

export function registerArcTests() {
  /**
   * The body of the test's mcfunction. Returns '' when not found (lets
   * the assertion fail with a readable message).
   */
  const getRaw = (r: unknown, name: string): string => {
    const raw = (r as { raw?: Record<string, string> }).raw
    return raw?.[`integrated_tests:${name}`] ?? ''
  }

  /**
   * Assert the test computed through a number provider rather than a
   * folded constant — the whole point is that the value comes out of
   * MC's number provider family at runtime.
   */
  const assertHasCompute = (r: unknown, name: string): void => {
    expect(getRaw(r, name)).toMatch(/compute default (float|integer)/)
  }

  for (const arcCase of ARC_CASES) {
    const id = `arc_${arcCase.name.toLowerCase()}`

    for (const variant of [
      { label: 'ArcSine', compute: (math: any, x: Float) => math.arcSine(x), expected: (v: number) => Math.asin(v) },
      { label: 'ArcCosine', compute: (math: any, x: Float) => math.arcCosine(x), expected: (v: number) => Math.acos(v) },
      { label: 'ArcTangent', compute: (math: any, x: Float) => math.arcTangent(x), expected: (v: number) => Math.atan(v) },
    ]) {
      const variantId = `${id}_${variant.label.toLowerCase()}`

      test(`Arc${variant.label}${arcCase.name}`, variantId, (create, pack) => create(() => {
        const { Test, _ } = pack

        // Every test gets its own storage — GameTests run in parallel, so
        // a shared one would have them stepping on each other.
        const storage = `integrated_tests:${variantId}`
        const x = pack.Data('storage', storage, 'x')
        x.set(NBT.float(arcCase.value))

        const out = pack.Data('storage', storage, 'out')
        pack.commands.data.modify(out).set.compute.default().float(
          pack._.Math(Float, (math) => {
            math.return(variant.compute(math, math.float(x)))
          }).toProvider(),
        )

        const expected = f(variant.expected(f(arcCase.value)))
        const tolerance = ARC_TOLERANCE_ULPS * ulp(expected)
        const tolerancePredicate = pack.Predicate(`${variantId}_tolerance`, {
          type: 'float_value_check',
          value: { type: 'minecraft:storage', storage, path: 'out' },
          test: { min: f(expected - tolerance), max: f(expected + tolerance) },
        })

        _.if(tolerancePredicate, () => Test.succeed()).else(() => Test.fail(out))
      }),
      async (r) => {
        expect(r.passed).toBe(true)
        assertHasCompute(r, variantId)
      })
    }
  }

  for (const signCase of SIGN_CASES) {
    const id = `sign_${signCase.name.toLowerCase()}`

    test(`Sign${signCase.name}`, id, (create, pack) => create(() => {
      const { Test, _ } = pack

      const storage = `integrated_tests:${id}`
      const x = pack.Data('storage', storage, 'x')
      x.set(NBT.float(signCase.value))

      const out = pack.Data('storage', storage, 'out')
      pack.commands.data.modify(out).set.compute.default().float(
        pack._.Math(Float, (math) => {
          math.return(math.sign(math.float(x)))
        }).toProvider(),
      )

      // `sign` is a comparison — exact, to the last bit.
      const expected = f(Math.sign(f(signCase.value)))
      const tolerancePredicate = pack.Predicate(`${id}_tolerance`, {
        type: 'float_value_check',
        value: { type: 'minecraft:storage', storage, path: 'out' },
        test: { min: expected, max: expected },
      })

      _.if(tolerancePredicate, () => Test.succeed()).else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
      assertHasCompute(r, id)
    })
  }

  // The sign of an INTEGER — the result's kind follows the value's.
  test('SignInteger', 'sign_integer', (create, pack) => create(() => {
    const { Test, _ } = pack

    const storage = 'integrated_tests:sign_integer'
    const x = pack.Data('storage', storage, 'x')
    x.set(NBT.int(-7))

    const out = pack.Data('storage', storage, 'out')
    pack.commands.data.modify(out).set.compute.default().integer(
      pack._.Math(Integer, (math) => {
        math.return(math.sign(math.integer(x)))
      }).toProvider(),
    )

    const tolerancePredicate = pack.Predicate('sign_integer_tolerance', {
      type: 'int_value_check',
      value: { type: 'minecraft:storage', storage, path: 'out' },
      test: { min: -1, max: -1 },
    })

    _.if(tolerancePredicate, () => Test.succeed()).else(() => Test.fail(out))
  }),
  async (r) => {
    expect(r.passed).toBe(true)
    assertHasCompute(r, 'sign_integer')
  })
}
