import { expect } from 'bun:test'
import { test } from './__setup'
import { Float, NBT } from '../../dist/exports/index.js'
import type {
  DataPointClass,
  FloatNumberProviderClass,
  SandstonePack,
} from '../../dist/exports/index.js'
import chalk from 'chalk-template'

/**
 * The logarithm, in-game.
 *
 * `math.log` has one shape per kind of base, and each shape is a
 * different tree:
 *
 *   - the **default** base is ten, hardcoded, and its `ln(10)` folds
 *     away at compile time;
 *   - a **literal** base folds the same way — `ln(base)` becomes a
 *     constant, so the tree carries a single `ln`;
 *   - a literal base of **two** takes the range reduction instead,
 *     which keeps the integer part of the result exact;
 *   - a **dynamic** base is read at runtime, so the tree carries a
 *     second `ln`.
 *
 * Every case asserts the result against the correctly-rounded float32
 * `log_base(x)`, widened by four ulps — the algorithm's own error is
 * at most one ulp over the whole input range, while a wrong base or a
 * dropped division would be off by orders of magnitude more.
 */

/** How the base is handed to `math.log`. */
type BaseKind = 'default' | 'number' | 'nbt' | 'handle' | 'dynamic'

type LogCase = {
  /** A short name — becomes the test's description. */
  name: string
  /** Which shape the base takes. */
  kind: BaseKind
  /** The base's value — the expected result is `log_base(x)`. */
  base: number
  /** The input. */
  x: number
  /** What this case exercises. */
  note: string
}

const LOG_CASES: LogCase[] = [
  { name: 'DefaultBase', kind: 'default', base: 10, x: 100, note: 'the hardcoded default base' },
  { name: 'DefaultBaseBelowOne', kind: 'default', base: 10, x: 0.01, note: 'x below one — the exponent is negative' },
  { name: 'DefaultBaseOne', kind: 'default', base: 10, x: 1, note: 'x == 1 — the logarithm is zero' },
  { name: 'LiteralBase', kind: 'number', base: 10, x: 1000, note: 'a literal base' },
  { name: 'LiteralBaseTwo', kind: 'number', base: 2, x: 1024, note: 'base two — the range reduction' },
  { name: 'LiteralBaseTwoBelowOne', kind: 'number', base: 2, x: 0.5, note: 'base two, x below one' },
  { name: 'LiteralBaseThree', kind: 'number', base: 3, x: 9, note: 'a base that is neither ten nor two' },
  { name: 'LiteralBaseThreeInexact', kind: 'number', base: 3, x: 2, note: 'a base that is neither ten nor two' },
  { name: 'NbtBase', kind: 'nbt', base: 10, x: 100, note: 'an NBT primitive base' },
  { name: 'HandleBase', kind: 'handle', base: 10, x: 100, note: 'a float handle wrapping a literal' },
  { name: 'HandleBaseTwo', kind: 'handle', base: 2, x: 8, note: 'a float handle wrapping two' },
  { name: 'DynamicBase', kind: 'dynamic', base: 10, x: 100, note: 'a base read at runtime' },
  { name: 'DynamicBaseTwo', kind: 'dynamic', base: 2, x: 8, note: 'a base read at runtime — two' },
]

const f = Math.fround

/** The float32 spacing at `value`. */
const ulp = (value: number): number => {
  if (value === 0) return f(Number.MIN_VALUE)
  const exponent = Math.floor(Math.log2(Math.abs(value)))
  return f(2 ** (exponent - 23))
}

/**
 * The provider for one case.
 *
 * The base goes in as the case's kind says: a literal, an NBT
 * primitive, a float handle, or a storage read. The dynamic base is
 * read from the block's own storage, so the provider carries the read
 * and the test writes the base before the provider is evaluated.
 */
const createLogProvider = (
  pack: SandstonePack,
  input: DataPointClass,
  base: DataPointClass,
  kind: BaseKind,
  baseValue: number,
): FloatNumberProviderClass => pack._.Math(Float, (math, x: Float) => {
  switch (kind) {
    case 'default':
      math.return(math.log(x))
      break
    case 'number':
      math.return(math.log(x, baseValue))
      break
    case 'nbt':
      math.return(math.log(x, NBT.float(baseValue)))
      break
    case 'handle':
      math.return(math.log(x, math.float(baseValue)))
      break
    case 'dynamic':
      math.return(math.log(x, math.float(base)))
      break
  }
}).toProvider(input)

console.log(chalk`{blue [test]} Registered ${LOG_CASES.length + 1} Tests`)

export function registerLogTests() {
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

  for (const logCase of LOG_CASES) {
    const id = `log_${logCase.name.toLowerCase()}`

    test(`Log${logCase.name}`, id, (create, pack) => create(() => {
      const { Test, _ } = pack

      // Every test gets its own storage — GameTests run in parallel, so
      // a shared one would have them stepping on each other.
      const storage = `integrated_tests:${id}`
      const input = pack.Data('storage', storage, 'input')
      input.set(NBT.float(logCase.x))

      // The dynamic base is read from the storage at runtime.
      const base = pack.Data('storage', storage, 'base')
      base.set(NBT.float(logCase.base))

      const out = pack.Data('storage', storage, 'out')
      pack.commands.data.modify(out).set.compute.default().float(
        createLogProvider(pack, input, base, logCase.kind, logCase.base),
      )

      const expected = f(Math.log(f(logCase.x)) / Math.log(f(logCase.base)))
      const tolerance = 4 * ulp(expected)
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

  // The same logarithm, run as a plain Math Block rather than a
  // provider — the imperative path lowers the same tree, but through
  // the chain analysis instead of the provider compiler.
  test('LogImperative', 'log_imperative', (create, pack) => create(() => {
    const { Test, _ } = pack

    const storage = 'integrated_tests:log_imperative'
    const input = pack.Data('storage', storage, 'input')
    input.set(NBT.float(100))

    const result = pack._.Math(Float, (math, x: Float) => {
      math.return(math.log(x, 10))
    })(input).data()

    // Copy the result into a path of our own so the assertion can
    // read it back.
    const out = pack.Data('storage', storage, 'out')
    pack.commands.data.modify(out).set.from(result)

    const expected = f(Math.log(f(100)) / Math.log(f(10)))
    const tolerance = 4 * ulp(expected)
    const tolerancePredicate = pack.Predicate('log_imperative_tolerance', {
      type: 'float_value_check',
      value: { type: 'minecraft:storage', storage, path: 'out' },
      test: { min: f(expected - tolerance), max: f(expected + tolerance) },
    })

    _.if(tolerancePredicate, () => Test.succeed()).else(() => Test.fail(out))
  }),
  async (r) => {
    expect(r.passed).toBe(true)
  })
}
