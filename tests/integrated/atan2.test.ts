import { expect } from 'bun:test'
import { test } from './__setup'
import { Float, NBT } from '../../dist/exports/index.js'
import chalk from 'chalk-template'

/**
 * The two-argument arctangent, in-game.
 *
 * `atan2` is where the quadrants live: the same ratio means a
 * different angle in each of the four, and the axes are their own
 * cases. Every one of them gets a test — a wrong quadrant is off by
 * half a turn or a full one, which no tolerance could hide.
 *
 * The last two cases are the extremes of the scale: `1e-30` and
 * `1e30` are where a naive `√(x² + y²)` would underflow to zero or
 * overflow to infinity.
 */

type Atan2Case = {
  /** A short name — becomes the test's description. */
  name: string
  /** The point's `y`. */
  y: number
  /** The point's `x`. */
  x: number
  /** What this case exercises. */
  note: string
}

const ATAN2_CASES: Atan2Case[] = [
  { name: 'FirstQuadrant', y: 1, x: 1, note: 'x > 0, y > 0' },
  { name: 'SecondQuadrant', y: 1, x: -1, note: 'x < 0, y > 0' },
  { name: 'ThirdQuadrant', y: -1, x: -1, note: 'x < 0, y < 0' },
  { name: 'FourthQuadrant', y: -1, x: 1, note: 'x > 0, y < 0' },
  { name: 'PositiveXAxis', y: 0, x: 1, note: 'y = 0, x > 0' },
  { name: 'NegativeXAxis', y: 0, x: -1, note: 'y = 0, x < 0' },
  { name: 'PositiveYAxis', y: 1, x: 0, note: 'x = 0, y > 0' },
  { name: 'NegativeYAxis', y: -1, x: 0, note: 'x = 0, y < 0' },
  { name: 'Origin', y: 0, x: 0, note: 'x = 0, y = 0 — zero by convention' },
  { name: 'ThreeFour', y: 3, x: 4, note: 'an inexact angle' },
  { name: 'SevenTwo', y: -2, x: 7, note: 'an inexact angle below the axis' },
  { name: 'Tiny', y: 1e-30, x: 1e-30, note: 'the squares underflow without the scale' },
  { name: 'Huge', y: 1e30, x: 1e30, note: 'the squares overflow without the scale' },
]

const f = Math.fround

/**
 * The tolerance, in ulps of the expected value.
 *
 * The polyfill has no trigonometry in it — a Taylor series with the
 * argument halved twice — so the only error left is the float32
 * rounding of the series: 4 ulps in simulation, over a sweep of
 * 3,000-odd points. In-game it is better still — 2 ulps at the worst,
 * and exact on most of the cases.
 */
const TOLERANCE_ULPS = 6

/** The float32 spacing at `value`. */
const ulp = (value: number): number => {
  if (value === 0) return f(Number.MIN_VALUE)
  const exponent = Math.floor(Math.log2(Math.abs(value)))
  return f(2 ** (exponent - 23))
}

console.log(chalk`{blue [test]} Registered ${ATAN2_CASES.length} Tests`)

export function registerAtan2Tests() {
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

  for (const atan2Case of ATAN2_CASES) {
    const id = `atan2_${atan2Case.name.toLowerCase()}`

    test(`Atan2${atan2Case.name}`, id, (create, pack) => create(() => {
      const { Test, _ } = pack

      // Every test gets its own storage — GameTests run in parallel, so
      // a shared one would have them stepping on each other.
      const storage = `integrated_tests:${id}`
      const y = pack.Data('storage', storage, 'y')
      y.set(NBT.float(atan2Case.y))
      const x = pack.Data('storage', storage, 'x')
      x.set(NBT.float(atan2Case.x))

      const out = pack.Data('storage', storage, 'out')
      pack.commands.data.modify(out).set.compute.default().float(
        pack._.Math(Float, (math) => {
          math.return(math.atan2(math.float(y), math.float(x)))
        }).toProvider(),
      )

      const expected = f(Math.atan2(f(atan2Case.y), f(atan2Case.x)))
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
