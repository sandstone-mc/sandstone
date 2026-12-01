import { expect, test } from 'bun:test'
import { createSandstonePack, Float } from '../dist/exports/index.js'

/**
 * Splitting a provider that is too deep for MC's JSON parser.
 *
 * Gson refuses to nest deeper than 255 levels, and a number provider
 * costs two levels per operation — so a provider built from more than
 * about 127 stacked operations does not parse at all. And because the
 * whole registry load fails with it, the failure takes the entire
 * datapack with it.
 *
 * These go through the public API — a math block's provider, and the
 * files it lands in — because that is where the limit has to hold.
 */

/** The JSON nesting depth of a value. */
const depthOf = (node: unknown): number => {
  if (Array.isArray(node)) {
    let max = 0
    for (const item of node) max = Math.max(max, depthOf(item))
    return 1 + max
  }
  if (node !== null && typeof node === 'object') {
    let max = 0
    for (const value of Object.values(node)) max = Math.max(max, depthOf(value))
    return 1 + max
  }
  return 0
}

/**
 * A math block whose returned expression is a chain `ops` operations
 * deep.
 *
 * The operations ALTERNATE: a chain of the same operation flattens
 * into a single n-ary provider, which has no depth at all.
 */
const buildProvider = (ops: number) => {
  const pack = createSandstonePack({
    workingDir: process.cwd(),
    namespace: 'bench',
    packUid: 'bench0001',
    packOptions: {
      datapack: { packFormat: 121, description: [{ text: 'x', color: 'gold' }] },
    },
  })

  const input = pack.Data('storage', 'minecraft:probe', 'input')

  pack._.Math(Float, (math: any) => {
    let handle = math.float(input)
    for (let i = 0; i < ops; i++) {
      handle = i % 2 === 0
        ? handle.add(math.float(1))
        : handle.multiply(math.float(1.0001))
    }
    math.return(handle)
  }).toProvider()

  const providers = [...pack.compile().entries()]
    .filter(([path]) => path.includes('context_float_provider'))
    .map(([, content]) => depthOf(JSON.parse(content)))

  return providers
}

test('a shallow provider stays in one file', () => {
  const providers = buildProvider(50)
  expect(providers).toHaveLength(1)
  expect(providers[0]).toBeLessThan(255)
})

test('a deep provider is split into files that each fit', () => {
  const providers = buildProvider(200)

  // More than one file — the tree was too deep to hold.
  expect(providers.length).toBeGreaterThan(1)

  // Every file has to fit under Gson's nesting limit.
  for (const depth of providers) {
    expect(depth).toBeLessThanOrEqual(250)
  }
})

test('the split uses as few files as it can', () => {
  // Each file holds at most 250 levels, so a tree of depth `d` cannot
  // need fewer than `d / 250` files — and one more than the floor
  // would mean it cut where a single cut would do.
  const providers = buildProvider(200)
  const depth = Math.max(...providers)

  const minimum = Math.ceil(depth / 250)
  expect(providers.length).toBeGreaterThanOrEqual(minimum)
  expect(providers.length).toBeLessThanOrEqual(minimum + 1)
})

test('a very deep provider is split into several bands', () => {
  // 400 operations is 800 levels of JSON — enough for several bands.
  // (The Math Block's own chain compilation is superlinear in the
  // chain's length, which is why this is not a thousand.)
  const providers = buildProvider(400)

  expect(providers.length).toBeGreaterThan(2)
  for (const depth of providers) {
    expect(depth).toBeLessThanOrEqual(250)
  }
})
