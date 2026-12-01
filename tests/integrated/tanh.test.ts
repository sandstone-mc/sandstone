import { expect } from 'bun:test'
import { test } from './__setup'
import { Float, NBT } from '../../dist/exports/index.js'
import chalk from 'chalk-template'

/**
 * The hyperbolic tangent, in-game.
 *
 * `tanh` is a polyfill with two branches — a Padé approximant for the
 * small end, where the exponential identity cancels, and the identity
 * itself beyond. The cases below are the ones that break one branch
 * or the other: the cancellation (small `x`), the crossover (`|x| = 1`),
 * and the overflow (`x` past 44, where `e^(2x)` leaves the float32
 * range).
 */

type TanhCase = {
  /** A short name — becomes the test's description. */
  name: string
  /** The argument. */
  value: number
  /** What this case exercises. */
  note: string
}

const TANH_CASES: TanhCase[] = [
  { name: 'Zero', value: 0, note: 'the origin' },
  { name: 'Tiny', value: 0.001, note: 'where the exponential cancels' },
  { name: 'Small', value: 0.1, note: 'still cancelling' },
  { name: 'Half', value: 0.5, note: 'the Padé branch' },
  { name: 'NegativeHalf', value: -0.5, note: 'the other side' },
  { name: 'One', value: 1, note: 'where the two branches meet' },
  { name: 'NegativeOne', value: -1, note: 'and on the other side' },
  { name: 'Two', value: 2, note: 'the exponential branch' },
  { name: 'Ten', value: 10, note: 'saturating' },
  { name: 'NegativeTen', value: -10, note: 'saturating the other way' },
  { name: 'Overflow', value: 50, note: 'e^100 would overflow a float32' },
  { name: 'NegativeOverflow', value: -50, note: 'and underflow the other way' },
]

const f = Math.fround

/**
 * The tolerance, in ulps of the expected value.
 *
 * The polyfill's error is two ulps in simulation, over a sweep of
 * 4,000-odd points.
 */
const TOLERANCE_ULPS = 4

/** The float32 spacing at `value`. */
const ulp = (value: number): number => {
  if (value === 0) return f(Number.MIN_VALUE)
  const exponent = Math.floor(Math.log2(Math.abs(value)))
  return f(2 ** (exponent - 23))
}

console.log(chalk`{blue [test]} Registered ${TANH_CASES.length} Tests`)

export function registerTanhTests() {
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
   * MC's float provider family at runtime.
   */
  const assertHasCompute = (r: unknown, name: string): void => {
    expect(getRaw(r, name)).toContain('compute default float')
  }

  for (const tanhCase of TANH_CASES) {
    const id = `tanh_${tanhCase.name.toLowerCase()}`

    test(`Tanh${tanhCase.name}`, id, (create, pack) => create(() => {
      const { Test, _ } = pack

      // Every test gets its own storage — GameTests run in parallel, so
      // a shared one would have them stepping on each other.
      const storage = `integrated_tests:${id}`
      const x = pack.Data('storage', storage, 'x')
      x.set(NBT.float(tanhCase.value))

      const out = pack.Data('storage', storage, 'out')
      pack.commands.data.modify(out).set.compute.default().float(
        pack._.Math(Float, (math) => {
          math.return(math.tanh(math.float(x)))
        }).toProvider(),
      )

      const expected = f(Math.tanh(f(tanhCase.value)))
      const tolerance = TOLERANCE_ULPS * ulp(expected)
      const tolerancePredicate = pack.Predicate(`${id}_tolerance`, {
        type: 'float_value_check',
        value: { type: 'minecraft:storage', storage, path: 'out' },
        test: { min: f(expected - tolerance), max: f(expected + tolerance) },
      })

      _.if(tolerancePredicate, () => Test.succeed()).else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
      assertHasCompute(r, id)
    })
  }
}
