import { expect } from 'bun:test'
import { test } from './__setup'
import { NBT, Float, type SandstonePack, type DataPointClass } from '../../dist/exports/index.js'
import chalk from 'chalk-template'

const RAW_CASES: Array<{ name: string, x: number, note: string }> = [
  { name: 'Quarter', x: 0.25, note: 'e = -2, x <= 1 → natlog on_true' },
  { name: 'Half', x: 0.5, note: 'e = -1, x <= 1 → natlog on_true' },
  { name: 'ThreeQuarters', x: 0.75, note: 'e = 0 band, x <= 1 → natlog on_true' },
  { name: 'HalfRoot', x: 0.7071067811865476, note: 'e = 0, lower edge of the band' },
  { name: 'One', x: 1, note: 'e = 0, x == 1 → natlog on_true' },
  { name: 'JustAboveOne', x: 1.0000002, note: 'e = 0, x > 1 → natlog on_false' },
  { name: 'RootTwo', x: 1.4142135, note: 'e = 0, just under the round-up edge' },
  { name: 'OneAndAHalf', x: 1.5, note: 'e = 1, x > 1 → natlog on_false' },
  { name: 'Two', x: 2, note: 'e = 1, exact power of two' },
  { name: 'Four', x: 4, note: 'e = 2, exact power of two' },
  { name: 'Eight', x: 8, note: 'e = 3, exact power of two' },
  { name: 'Ten', x: 10, note: 'e = 3, x > 1 → natlog on_false' },
  { name: 'Tenth', x: 0.1, note: 'e = -3, x <= 1 → natlog on_true' },
  { name: 'Thousandth', x: 0.001, note: 'e = -10, x <= 1 → natlog on_true' },
  { name: 'Millionth', x: 1e-6, note: 'e = -20, x <= 1 → natlog on_true' },
  { name: 'Million', x: 1e6, note: 'e = 20, x > 1 → natlog on_false' },
  { name: 'Huge', x: 1e30, note: 'e = 100, x > 1 → natlog on_false' },
  { name: 'Tiny', x: 1e-30, note: 'e = -100, x <= 1 → natlog on_true' },
  // The ends of the float32 range, where the range reduction's mantissa
  // is one `2^e` away from overflowing. `2^128` is past the largest
  // float32, so the mantissa cannot be formed by multiplying by `2^-e`
  // there — it has to be formed by dividing by `2^e`.
  { name: 'MaxFloat', x: 3.4028234663852886e38, note: 'e = 128, the largest float32' },
  { name: 'TwoPowNeg128', x: 2 ** -128, note: 'e = -128, `2^-e` overflows' },
  { name: 'MinSubnormal', x: 1.401298464324817e-45, note: 'e = -149, the smallest float32' },
] as const

export type LnCase = {
  /** A short name — becomes the test's description. */
  name: string
  /** The input. */
  x: number
  /** What this input exercises. */
  note: string
  /** The correctly-rounded float32 natural logarithm of `x`. */
  expected: number
  /** The lower bound of the accepted range. */
  lo: number
  /** The upper bound of the accepted range. */
  hi: number
}

const f = Math.fround

/** The float32 spacing at `value`. */
const ulp = (value: number): number => {
  if (value === 0) return f(Number.MIN_VALUE)
  const exponent = Math.floor(Math.log2(Math.abs(value)))
  return f(2 ** (exponent - 23))
}

/**
 * The branch matrix, with the accepted range for each input.
 */
const LN_CASES: LnCase[] = RAW_CASES.map((entry) => {
  const expected = f(Math.log(f(entry.x)))
  const tolerance = 4 * ulp(expected)
  return {
    ...entry,
    expected,
    lo: f(expected - tolerance),
    hi: f(expected + tolerance),
  }
})


console.log(chalk`{blue [test]} Registered ${LN_CASES.length + 2} Tests`)

const createLnProvider = (pack: SandstonePack, input: DataPointClass) => pack._.Math(Float, (_, x: Float) => _.return(_.ln(x))).toProvider(input)

export function registerLnTests() {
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

  for (const lnCase of LN_CASES) {
    const id = `ln_${lnCase.name.toLowerCase()}`

    test(`Ln${lnCase.name}`, id, (create, pack) => create(() => {
      const { Test, _ } = pack

      // Every test gets its own storage — GameTests run in parallel, so
      // a shared one would have them stepping on each other.
      const storage = `integrated_tests:${id}`
      const input = pack.Data('storage', storage, 'input')
      input.set(NBT.float(lnCase.x))

      const out = pack.Data('storage', storage, 'out')
      pack.commands.data.modify(out).set.compute.default().float(createLnProvider(pack, input))

      const tolerance = pack.Predicate(`${id}_tolerance`, {
        type: 'float_value_check',
        value: { type: 'minecraft:storage', storage, path: 'out' },
        test: { min: lnCase.lo, max: lnCase.hi },
      })

      _.if(tolerance, () => Test.succeed()).else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
      assertHasCompute(r, id)
    })
  }

  const parityCases = [
    { name: 'below_one', x: 0.5 },
    { name: 'above_one', x: 2 },
  ]

  for (const parity of parityCases) {
    const id = `ln_parity_${parity.name}`
    const lnCase = LN_CASES.find((entry) => entry.x === parity.x)!

    test(`LnNatlogParity${parity.name}`, id, (create, pack) => create(() => {
      const { Test, _ } = pack

      const storage = `integrated_tests:${id}`
      const input = pack.Data('storage', storage, 'input')
      input.set(NBT.float(parity.x))

      const out = pack.Data('storage', storage, 'out')
      pack.commands.data.modify(out).set.compute.default().float(createLnProvider(pack, input))

      // Both must land inside the same range.
      const tolerance = pack.Predicate(`${id}_tolerance`, {
        type: 'all_of',
        terms: [
          {
            type: 'minecraft:float_value_check',
            value: { type: 'storage', storage, path: 'out' },
            test: { min: lnCase.lo, max: lnCase.hi },
          },
          {
            type: 'minecraft:float_value_check',
            value: { type: 'storage', storage, path: 'ln.out' },
            test: { min: lnCase.lo, max: lnCase.hi },
          },
        ],
      })

      _.if(tolerance, () => Test.succeed()).else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
      assertHasCompute(r, id)
    })
  }
}
