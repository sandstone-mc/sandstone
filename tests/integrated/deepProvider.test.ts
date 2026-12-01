import { expect } from 'bun:test'
import { test } from './__setup'
import { Float, NBT } from '../../dist/exports/index.js'
import chalk from 'chalk-template'

/**
 * A provider too deep for MC's JSON parser — in-game.
 *
 * Gson refuses to nest deeper than 255 levels, and a number provider
 * costs two levels per operation. The Math Block's provider trees get
 * deep easily: they have no sharing, so a polyfill that re-uses its
 * argument at every level of a series produces a tree hundreds of
 * levels deep.
 *
 * A provider that breaks the limit does not just fail to parse — the
 * whole registry load fails with it, so the ENTIRE datapack stops
 * reloading. That is the failure this exercises: the compiler splits
 * the tree into files that each fit, and MC evaluates the result.
 *
 * The chain here is long enough to need splitting, and it alternates
 * operations — a chain of the same operation flattens into a single
 * n-ary provider, which has no depth at all.
 */

/** How many operations the chain has. */
const OPS = 200

/** The multiplier the odd-numbered operations use. */
const MULTIPLIER = 1.0001

const f = Math.fround

/**
 * The value the chain computes, in float32.
 *
 * MC's `add` and `mul` round per step, so the simulation does too.
 */
const expectedValue = (): number => {
  let value = f(1)
  for (let i = 0; i < OPS; i++) {
    value = i % 2 === 0 ? f(value + 1) : f(value * f(MULTIPLIER))
  }
  return value
}

console.log(chalk`{blue [test]} Registered 1 Tests`)

export function registerDeepProviderTests() {
  test('DeepProvider', 'deep_provider', (create, pack) => create(() => {
    const { Test, _ } = pack

    const storage = 'integrated_tests:deep_provider'
    const x = pack.Data('storage', storage, 'x')
    x.set(NBT.float(1))

    const out = pack.Data('storage', storage, 'out')
    pack.commands.data.modify(out).set.compute.default().float(
      pack._.Math(Float, (math) => {
        let handle = math.float(x)
        for (let i = 0; i < OPS; i++) {
          handle = i % 2 === 0
            ? handle.add(math.float(1))
            : handle.multiply(math.float(MULTIPLIER))
        }
        math.return(handle)
      }).toProvider(),
    )

    const expected = expectedValue()
    // The chain is long, so the tolerance is relative — a few ulps of
    // the result.
    const tolerance = Math.abs(expected) * 1e-5
    const tolerancePredicate = pack.Predicate('deep_provider_tolerance', {
      type: 'float_value_check',
      value: { type: 'minecraft:storage', storage, path: 'out' },
      test: { min: f(expected - tolerance), max: f(expected + tolerance) },
    })

    _.if(tolerancePredicate, () => Test.succeed()).else(() => Test.fail(out))
  }),
  async (r) => {
    expect(r.passed).toBe(true)
    const raw = (r as { raw?: Record<string, string> }).raw
    expect(raw?.['integrated_tests:deep_provider'] ?? '').toContain('compute default float')
  })
}
