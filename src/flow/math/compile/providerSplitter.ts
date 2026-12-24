import {
  CONTEXT_FLOAT_PROVIDER_TYPES_SET,
  CONTEXT_INT_PROVIDER_TYPES_SET,
} from '../../../arguments/generated/registry-sets'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import type {
  FloatNumberProviderClass,
  FloatNumberProviderClassArguments,
  IntegerNumberProviderClass,
  IntegerNumberProviderClassArguments,
} from '../../../core/resources/datapack/numberProvider'
import { MathProviderJson } from './mathProviderCompiler'

// TODO: Improve comments

export type ProviderFamily = 'float' | 'integer'

export const MAX_PROVIDER_DEPTH = 250

export interface SplitProviderPart {
  name: string
  family: ProviderFamily
  json: MathProviderJson
}

export interface SplitProviderResult {
  json: MathProviderJson
  parts: SplitProviderPart[]
}

/**
 * The JSON nesting depth of a value.
 *
 * An object or an array counts as one level; a leaf does not. A
 * provider chain therefore costs two levels per operation — the
 * provider object and its `inputs` array.
 */
export const depthOf = (node: MathProviderJson): number => {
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
 * The provider family of a node, if it is a number provider at all.
 *
 * Predicates (`minecraft:float_value_check`) are a different
 * resource type and are never extracted — but their contents hold
 * providers, and those are.
 */
const providerFamily = (node: MathProviderJson): ProviderFamily | undefined => {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return undefined
  const type = (node as { type?: unknown }).type
  if (typeof type !== 'string') return undefined
  if (CONTEXT_FLOAT_PROVIDER_TYPES_SET.has(type)) return 'float'
  if (CONTEXT_INT_PROVIDER_TYPES_SET.has(type)) return 'integer'
  return undefined
}

/** The child slots of a value — its entries, or its items. */
const slotsOf = (node: MathProviderJson): [string | number, MathProviderJson][] => {
  if (Array.isArray(node)) {
    return node.map((item, index) => [index, item] as [number, MathProviderJson])
  }
  if (node !== null && typeof node === 'object') {
    return Object.entries(node) as [string, MathProviderJson][]
  }
  return []
}

/** A subtree chosen for extraction. */
interface ExtractionTarget {
  /** The steps from the root of the tree being split to the target. */
  path: (string | number)[]
  /** The target node. */
  node: MathProviderJson
  /** The target's provider family. */
  family: ProviderFamily
}

/**
 * The band of the tree to move into a file of its own.
 *
 * The target is the biggest subtree that still fits in one file — the
 * largest band the tree can be cut into. That is what keeps the file
 * count down: each file holds a full band, so a tree of depth `d`
 * needs about `d / limit` files, and no arrangement can do better,
 * since no file holds more than `limit` levels.
 *
 * The target has to be a proper descendant. The root's own subtree is
 * the deepest thing in the tree, but moving the root into a file
 * would leave the root file holding nothing but a reference to
 * everything else — no progress, and no end.
 */
const findTarget = (
  node: MathProviderJson,
  limit: number,
  heights: WeakMap<object, number>,
): ExtractionTarget | undefined => {
  let best: ExtractionTarget | undefined
  let bestHeight = 0

  // The path is tracked by mutation, not copied — copying it per node
  // would make the walk quadratic in the tree's depth, and the trees
  // this runs on are thousands of levels deep. It is copied only when
  // a candidate is found.
  const path: (string | number)[] = []

  const walk = (current: MathProviderJson) => {
    const family = providerFamily(current)
    const height = heights.get(current as object) ?? 1
    // The subtree has to fit in a file of its own. It also has to be
    // tall enough that replacing it with a reference removes levels —
    // a provider one level tall would leave the tree the same height,
    // and the split would never converge.
    if (family !== undefined && height >= 2 && height <= limit && height > bestHeight) {
      bestHeight = height
      best = { path: [...path], node: current, family }
    }
    for (const [key, child] of slotsOf(current)) {
      if (child !== null && typeof child === 'object') {
        path.push(key)
        walk(child)
        path.pop()
      }
    }
  }

  walk(node)
  return best
}

/**
 * The height of every subtree, in one pass.
 *
 * The split needs each subtree's height — to know which of them fit
 * in a file — and the tree has thousands of nodes, so the heights are
 * computed once rather than recomputed per node.
 */
const heightsOf = (node: MathProviderJson, heights: WeakMap<object, number>): number => {
  const cached = heights.get(node as object)
  if (cached !== undefined) return cached
  let max = 0
  for (const [, child] of slotsOf(node)) {
    if (child !== null && typeof child === 'object') {
      max = Math.max(max, heightsOf(child, heights))
    }
  }
  const height = 1 + max
  heights.set(node as object, height)
  return height
}

/** Replace the value at a path, in place. */
const replaceAt = (node: MathProviderJson, path: (string | number)[], value: MathProviderJson): MathProviderJson => {
  if (path.length === 0) return value
  const [key, ...rest] = path
  if (Array.isArray(node)) {
    const index = key as number
    node[index] = replaceAt(node[index], rest, value)
  } else {
    const record = node as unknown as Record<string, MathProviderJson>
    record[key] = replaceAt(record[key as string], rest, value)
  }
  return node
}

interface SplitContext {
  /** The namespace the references are qualified with. */
  namespace: string
  /** The depth limit for each file. */
  limit: number
  /** Allocates a unique resource name for an extracted provider. */
  allocateName: () => string
  /** The providers extracted so far. */
  parts: SplitProviderPart[]
}

/**
 * Move the subtrees that are too deep into their own providers.
 */
const outline = (node: MathProviderJson, context: SplitContext) => {
  let current = node

  for (;;) {
    if (depthOf(current) <= context.limit) return current

    // The tree changes with every extraction, so the heights are
    // recomputed each time round.
    const heights = new WeakMap<object, number>()
    heightsOf(current, heights)

    const target = findTarget(current, context.limit, heights)
    if (!target) return current

    const inner = outline(target.node, context)
    const name = context.allocateName()
    context.parts.push({ name, family: target.family, json: inner })

    current = replaceAt(current, target.path, `${context.namespace}:${name}` as unknown as MathProviderJson)
  }
}

/**
 * Split a compiled provider into one that MC can parse.
 *
 * The root provider's JSON comes back with its deep parts replaced by
 * ids; the parts themselves are returned alongside, each with the name
 * it should be registered under.
 */
export const splitProvider = <T extends MathProviderJson>(
  json: T,
  options: {
    /** The namespace the references are qualified with. */
    namespace: string
    /** Allocates a unique resource name for an extracted provider. */
    allocateName: () => string
    /** The depth limit per file. Defaults to `MAX_PROVIDER_DEPTH`. */
    limit?: number
  },
): { json: T, parts: SplitProviderPart[] } => {
  const parts: SplitProviderPart[] = []
  const context: SplitContext = {
    namespace: options.namespace,
    limit: options.limit ?? MAX_PROVIDER_DEPTH,
    allocateName: options.allocateName,
    parts,
  }
  const outlined = outline(json, context) as unknown as T
  return { json: outlined, parts }
}

export const registerProvider = (
  core: SandstoneCore,
  family: ProviderFamily,
  name: string,
  json: MathProviderJson,
): FloatNumberProviderClass | IntegerNumberProviderClass => {
  const pack = core.pack

  const [namespace, resourceName] = name.includes(':')
    ? name.split(':')
    : [pack.defaultNamespace, name]

  let partIndex = 0
  const { json: outlined, parts } = splitProvider(json, {
    namespace,
    allocateName: () => `${resourceName}_part${partIndex++}`,
  })

  for (const part of parts) {
    if (part.family === 'integer') {
      pack.NumberProvider(
        'integer',
        part.name,
        part.json as unknown as IntegerNumberProviderClassArguments['json'],
      )
    } else {
      pack.NumberProvider(
        'float',
        part.name,
        part.json as unknown as FloatNumberProviderClassArguments['json'],
      )
    }
  }

  if (family === 'integer') {
    return pack.NumberProvider(
      'integer',
      name,
      outlined as unknown as IntegerNumberProviderClassArguments['json'],
    )
  }
  return pack.NumberProvider(
    'float',
    name,
    outlined as unknown as FloatNumberProviderClassArguments['json'],
  )
}
