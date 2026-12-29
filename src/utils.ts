/* eslint-disable operator-linebreak */
/* eslint-disable @typescript-eslint/no-non-null-assertion */

import fs from 'fs-extra'
import * as util from 'util'
import type { MultipleEntitiesArgument } from './arguments/selector'
import type { Node } from './core/nodes'
import type { UUIDinNumber } from './variables/UUID'

export type NonEmptyString = (`${any}${string}` & { __brand?: never })

export type NamespacedString = (`${string}:${string}` & { __brand?: never })

/**
 * Allows to get autocompletion on string unions, while still allowing generic strings.
 * @see https://github.com/microsoft/TypeScript/issues/29729#issuecomment-700527227
 */
export type LiteralUnion<T extends string> = T | (NonEmptyString & Record<never, never>)

export type NamespacedLiteralUnion<T extends string> = T | (NamespacedString & Record<never, never>)

export type AtLeastOne<T> = [T, ...T[]]

// biome-ignore lint/complexity/noBannedTypes: It can take any function, including constructors.
export type HideFunctionProperties<T extends Function> = T & {
  /** @deprecated */
  call: T['call']
  /** @deprecated */
  apply: T['apply']
  /** @deprecated */
  bind: T['bind']
  /** @deprecated */
  prototype: T['prototype']
  /** @deprecated */
  length: T['length']
  /** @deprecated */
  arguments: T['arguments']
  /** @deprecated */
  caller: T['caller']
  /** @deprecated */
  readonly name: T['name']
  /** @deprecated */
  [Symbol.hasInstance]: (value: unknown) => boolean
}

export type BASIC_CONFLICT_STRATEGIES = 'throw' | 'replace' | 'warn' | 'rename' | 'ignore'

export type OmitFirst<T extends unknown[]> = T extends [infer _, ...infer B] ? B : []

export function isAsyncFunction(
  func: ((...args: any[]) => void) | ((...args: any[]) => Promise<void>),
): func is (...args: any[]) => Promise<void> {
  if (util.types) {
    // We are in NodeJS, so we can use the builtin check
    return util.types.isAsyncFunction(func)
  }

  /*
   * We might be in a browser, or another weird environment
   * Try a native way first.
   */
  if (func.constructor.name === 'AsyncFunction') {
    return true
  }

  // Okay, we need a stronger check.
  const string = func.toString().trim()

  return !!(
    // native
    (
      string.match(/^async /) ||
      // babel (this may change, but hey...)
      string.match(/return _ref[^.]*\.apply/)
    )
  )
}

export function isPromise(promise: any): promise is Promise<unknown> {
  return promise && typeof promise.then === 'function' && promise[Symbol.toStringTag] === 'Promise'
}

/**
 * Create a brand checker for a class without importing it (avoiding circular deps).
 * Returns a type guard function that checks for the brand symbol.
 *
 * @example
 * import type { TagClass } from 'sandstone/core/resources/datapack/tag'
 * const isTagClass = createBrandChecker<TagClass<string>>('TagClass')
 * if (isTagClass(value)) {
 *   // value is a TagClass instance
 * }
 */
export function createBrandChecker<T>(className: string): (value: unknown) => value is T {
  const brand = Symbol.for(`sandstone.${className}`)
  return (value: unknown): value is T => {
    return typeof value === 'object' && value !== null && brand in value
  }
}

export type Either<A extends Record<string, any>, B extends Record<string, any>> = (
  | {
      [K in keyof A | keyof B]?: K extends keyof A ? A[K] : never
    }
  | {
      [K in keyof A | keyof B]?: K extends keyof B ? B[K] : never
    }
)

export type WithMCNamespace<T extends string> = `minecraft:${T}` | T

export interface CreateLazyProxyOptions<TKey extends string, TSource> {
  /**
   * Function to fetch the source object/method for a given key. Called
   * lazily on each property access so the source can be swapped at
   * runtime (e.g. when the active `SandstonePack` changes).
   */
  getSource: (key: TKey) => TSource
  /** Label used in error messages, e.g. `'Command'` or `'Pack method'`. */
  label: string
  /**
   * Whether to bind sub-methods to the source they were accessed from.
   *
   * Set `true` for sources where sub-methods are regular class methods
   * that depend on `this` (e.g. `SandstonePack` methods). Set `false`
   * (default) when the source is already responsible for its own
   * binding.
   */
  bind?: boolean
}

/**
 * Build a `Proxy` that lazily resolves each top-level key to a source
 * value via `getSource(key)`. The resolved value can be invoked as a
 * function (delegated to the source) and probed for sub-properties
 * (forwarded to the source). Mirrors the two-stage `Proxy(fn, handler)`
 * shape used by the `commandsProxy` and `packMethodsProxy` in
 * `sandstone.ts`.
 *
 * @param options.getSource Returns the source for a key. The source can
 *   be a function, a class instance, or any object with sub-properties.
 * @param options.label Used in the "X is not callable" error message.
 * @param options.bind When `true`, sub-methods are bound to their parent
 *   source to preserve `this` context (needed for class methods). When
 *   omitted/`false`, sub-methods are returned as-is (the source has
 *   already bound them or uses arrow functions).
 */
export function createLazyProxy<
  TKey extends string,
  TSource,
  TShape extends { [K in TKey]?: any },
>(options: CreateLazyProxyOptions<TKey, TSource>): TShape {
  const { getSource, label, bind: shouldBind = false } = options
  return new Proxy({} as TShape, {
    get<K extends TKey>(_target: object, prop: K): TShape[K] {
      // Create a function that delegates to the actual source when called.
      const fn = (...args: unknown[]): unknown => {
        const source = getSource(prop)
        if (typeof source === 'function') {
          return (source as (...args: unknown[]) => unknown)(...args)
        }
        throw new Error(`${label} '${prop}' is not callable`)
      }

      // Return a proxy that intercepts both function calls and sub-property
      // access. Sub-properties are read off the source on each access so
      // mutations to the source (e.g. `sandstonePack.commands.foo =
      // newCommand`) take effect immediately.
      return new Proxy(fn, {
        get(_target: object, subProp: string | symbol): unknown {
          const source = getSource(prop) as unknown as Record<string | symbol, unknown>
          const value = source[subProp]
          if (
            shouldBind &&
            typeof value === 'function' &&
            typeof (value as (...args: unknown[]) => unknown).bind === 'function'
          ) {
            return (value as (...args: unknown[]) => unknown).bind(source)
          }
          return value
        },
        apply(_target: object, _thisArg: unknown, args: unknown[]): unknown {
          const source = getSource(prop)
          if (typeof source === 'function') {
            return (source as (...args: unknown[]) => unknown)(...args)
          }
          throw new Error(`${label} '${prop}' is not callable`)
        },
      }) as TShape[K]
    },
  })
}

export function makeCallableProxy(func: any, object: any) {
  return new Proxy(func, {
    apply: (_t, _thisArg, args) => Reflect.apply(func, object, args),
    get: (_t, p, _r) => object[p],
    set: (_t, p, value, _r) => {
      object[p] = value
      return value
    },
    getPrototypeOf: (_t) => Object.getPrototypeOf(object),
    ownKeys: (_t) => {
      return Reflect.ownKeys(object);
    },
    getOwnPropertyDescriptor: (_t, prop) => {
      return Reflect.getOwnPropertyDescriptor(object, prop);
    },
    has: (_t, prop) => {
      return Reflect.has(object, prop);
    }
  }) as any
}

export interface CallableInstance {
  __call__: (...args: any[]) => any
}
type CallableClass = new (...args: any[]) => CallableInstance

export function makeClassCallable<C extends CallableClass>(Class_: C): MakeClassCallable<C> {
  return new Proxy(Class_, {
    construct: (_t, argArray, _nt) => {
      const obj = new Class_(...argArray)
      const result = makeCallableProxy(obj.__call__, obj)
      // TODO: Figure this out

      // result.makeCallable(result)
      return result
    },
  }) as any
}

export type MakeInstanceCallable<T extends CallableInstance> = T & T['__call__']
export type MakeClassCallable<T extends CallableClass> = new (
  ...args: ConstructorParameters<T>
) => MakeInstanceCallable<InstanceType<T>>

export function makeCallable<T, F extends (...args: any[]) => any>(object: T, func: F, useProxy = false): T & F {
  if (useProxy) {
    return makeCallableProxy(func, object)
  }

  const { name, ...objectExceptName } = object as T & { name?: unknown }

  // Everything can be assigned except the name
  const result = Object.assign(func, objectExceptName as unknown as T)

  if (name !== undefined) {
    const descriptor = Object.getOwnPropertyDescriptor(func, 'name')!
    descriptor.value = name
    Object.defineProperty(func, 'name', descriptor)
  }

  return result
}

type TupleSplit<T, N extends number, O extends readonly any[] = readonly []> = O['length'] extends N
  ? [O, T]
  : T extends readonly [infer F, ...infer R]
    ? TupleSplit<readonly [...R], N, readonly [...O, F]>
    : [O, T]

type TakeFirst<T extends readonly any[], N extends number> = TupleSplit<T, N>[0]

type SkipFirst<T extends readonly any[], N extends number> = TupleSplit<T, N>[1]

type TupleSlice<T extends readonly any[], S extends number, E extends number> = SkipFirst<TakeFirst<T, E>, S>

export type SlicedArguments<
  T extends (...args: any[]) => any,
  FROM extends number | undefined = undefined,
  TO extends number | undefined = undefined,
> = TupleSlice<Parameters<T>, FROM extends undefined ? 0 : FROM, TO extends undefined ? Parameters<T>['length'] : TO>

export type PartialFunction<
  T extends (...args: any[]) => any,
  FROM extends number | undefined = undefined,
  TO extends number | undefined = undefined,
> = (...args: SlicedArguments<T, FROM, TO>) => ReturnType<T>

export type DropFirstArg<T> =
  T extends {
    (first: any, ...args: infer A1): infer R1
    (first: any, ...args: infer A2): infer R2
  } ? {
    (...args: A1): R1
    (...args: A2): R2
  } : never

/* Ported from https://github.com/AjaxGb/mc-uuid-converter/blob/master/convert.js */
const uuidBytes = new Uint8Array(16)
const uuid = new DataView(uuidBytes.buffer)

export function randomUUID() {
  crypto.getRandomValues(uuidBytes)

  // Set version to 4 (random)
  // eslint-disable-next-line no-bitwise
  uuidBytes[6] = (uuidBytes[6] & 0x0f) | (4 << 4)
  // Set variant to 1 (Leach–Salz)
  // eslint-disable-next-line no-bitwise
  uuidBytes[8] = (uuidBytes[8] & 0x3f) | 0x80

  const array: number[] = []
  // eslint-disable-next-line no-plusplus
  for (let i = 0; i < 4; i++) {
    array.push(uuid.getInt32(i * 4, false))
  }

  return array as UUIDinNumber
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export type UnionToIntersection<U> = (
  (U extends any ? (k: U) => void : never) extends ((k: infer I) => void) ? I : never
)

export type LastOf<T> = (
  UnionToIntersection<T extends any ? () => T : never> extends () => (infer R) ? R : never
)

export type Push<T extends any[], V> = [...T, V]

export type UnionToTuple<T, L = LastOf<T>, N = [T] extends [never] ? true : false> = (
  true extends N ? [] : Push<UnionToTuple<Exclude<T, L>>, L>
)

export type PowerSet<T, Keys extends any[] = UnionToTuple<keyof T>> = (
  Keys extends [infer Head, ...infer Rest]
  ? PowerSet<T, Rest> | (
    Head extends keyof T
    ? { [K in Head]: NonNullable<T[K]> } & PowerSet<T, Rest>
    : never
  )
  : Record<string, never>
)

export type Prettify<T> = ({
  [K in keyof T]: T[K]
} & {})

/**
 * Helper to add key-value pairs to an object if the values are not undefined.
 *
 * @returns An object with the key-value pairs if the values are not undefined, otherwise an empty object.
 */
export function add<O extends Record<string, any>>(obj: O): Prettify<PowerSet<O>> {
  const filtered = {}

  for (const key of Object.keys(obj)) {
    const value = obj[key]
    if (value !== undefined) {
      // @ts-ignore
      filtered[key] = value
    }
  }

  // @ts-ignore
  return filtered
}

export type RemoveArrayRepeats<T extends readonly any[]> = {
  [K in keyof T]: T[number] extends { [P in keyof T]: P extends K ? never : T[P] }[number] ? never : T[K]
}

export function iterateEntries(node: Map<string, any>, fn: (val: any) => any) {
  const newNode: Record<string, any> = {}
  node.forEach(([key, val]) => {
    newNode[key] = fn(val)
  })
  return newNode
}

export interface PackEntry {
  added: number
  downloads: { [key: string]: number }
  updated: number
  owner: string
}

export interface UserData {
  displayName: string
}

// eslint-disable-next-line no-shadow
export enum HTTPResponses {
  OK = 200,
  CREATED = 201,
  BAD_REQUEST = 400,
  UNAUTHORIZED = 401,
  FORBIDDEN = 403,
  NOT_FOUND = 404,
  CONFLICT = 409,
  SERVER_ERROR = 500,
}

export type ReviewState = 'verified' | 'pending' | 'unsubmitted' | 'rejected'

export async function safeWrite(...args: Partial<Parameters<(typeof fs)['writeFile']>>) {
  if (typeof args[0] !== 'string') throw new Error('unimplemented')

  await fs.ensureDir(args[0].replace(/(?:\/|\\)(?:.(?!(?:\/|\\)))+$/, ''))

  return fs.writeFile(...(args as Parameters<(typeof fs)['writeFile']>))
}

export function sanitizeTarget(target: MultipleEntitiesArgument<false>) {
  return `${target}`.toLowerCase().replaceAll(/-|=|\[|\]|\{|\}|:|"|'|,|@/g, '_')
}

export const INSPECT_INDENT = '  '

const INSPECT_BRACKET_COLORS = [
  'yellow',
  'green',
  'cyan',
  'blue',
  'magenta',
  'redBright',
  'yellowBright',
  'greenBright',
  'cyanBright',
  'blueBright',
  'magentaBright',
] as const

export function inspectBracketColor(indent: string): typeof INSPECT_BRACKET_COLORS[number] {
  return INSPECT_BRACKET_COLORS[(indent.length / INSPECT_INDENT.length) % INSPECT_BRACKET_COLORS.length]
}

/**
 * Formats a debug string for a class instance, including its arguments and body.
 * Must be called from the [util.inspect.custom] method.
 *
 * @param className The name of the class.
 * @param args The arguments passed to the class instance. It can be an array or an object.
 * @param body The body of the class instance, typically an array of nodes.
 * @param currentIndent The current indentation level.
 */
export function formatDebugString(
  className: string,
  args: undefined | any[] | Record<string, any> | string,
  body: Node[] | undefined,
  currentIndent: string | undefined,
) {
  const indent = currentIndent || ''
  const nextIndent = indent + INSPECT_INDENT
  const options = { indent: nextIndent } as any

  let argsString
  if (typeof args === 'string') {
    argsString = args
  } else if (Array.isArray(args)) {
    argsString = args.map((arg) => util.inspect(arg, options)).join(', ')
    if (argsString.includes('\n')) {
      argsString = `\n${nextIndent}${args.map((arg) => util.inspect(arg, options).replaceAll('\n', `\n${nextIndent}`)).join(`,\n${nextIndent}`)}`
    }
  } else if (args && typeof args === 'object') {
    argsString = Object.entries(args)
      .map(([key, value]) => `${key}: ${util.inspect(value, options)}`)
      .join(', ')
  } else {
    argsString = ''
  }

  const bodyString =
    typeof body === 'undefined'
      ? ''
      : body
        .map((node) => {
          return util.inspect(node, options)
        })
        .join(`\n${nextIndent}`)

  const bracketColor = inspectBracketColor(indent)

  const realArgsString = argsString.length === 0 ? '' : `(${argsString})`
  const realBodyString =
    bodyString.length === 0
      ? ''
      : ` ${util.styleText(bracketColor, '{')}\n${nextIndent}${bodyString}\n${indent}${util.styleText(bracketColor, '}')}`

  const classNameString = (util as any).styleText('green', className)

  return `${classNameString}${realArgsString}${realBodyString}`
}

export type AllKeys<T> = T extends T ? keyof T : never

type GetConstructorArgs<T> = T extends new (...args: infer U) => any ? U : never
export class Set<T> extends global.Set<T> {
  // oxlint-disable-next-line
  constructor(...args: GetConstructorArgs<typeof global.Set<T>>) {
    super(...args)
  }

  has(value: unknown) {
    return super.has(value as any)
  }
}

export type SetType<T> = T extends Set<infer U> ? U : never

type TestMembers<T, TestDispatcher> = {
  [K in keyof T]: TestDispatcher[K extends keyof TestDispatcher ? K : never]
}

type NegatedMembers<T> = {
  [K in keyof T as `!${Extract<K, string>}`]?: Record<string, never>
}

export type MemberModifiers<T> = Partial<T> & NegatedMembers<T>

type UnknownKey<UnknownValue> = {
  [K in NamespacedString]?: UnknownValue
}

type UnknownNegatableKey<UnknownValue> = ({
  [K in `!${string}:${string}`]?: Record<string, never>
} & {
  [K in NamespacedString]?: UnknownValue | Record<string, never>
})

type McdocIDMapBase<Dispatcher, UnknownValue> = Dispatcher & UnknownKey<UnknownValue>

/**
 * A mapping of dispatcher IDs to their corresponding value types.
 * 
 * Also supports unknown namespaced IDs.
 * 
 * Must specify at least one key.
 * 
 * ----
 * 
 * Disclaimers:
 * - Do not reference an ID multiple times. Multiple keys for the same ID (e.g. `acacia_button` and `minecraft:acacia_button`) will not cause a Typescript error due to limitations, but will cause an error in-game.
 * - Unknown IDs will not satisfy the Typed requirement of specifying at least one key, so either a known key must be also specified or `as any` must be placed at the end of the object.
 */
export type McdocIDMap<Dispatcher, UnknownValue> = Partial<McdocIDMapBase<Dispatcher, UnknownValue>> & {
  [K in keyof Dispatcher]-?: Record<K, McdocIDMapBase<Dispatcher, UnknownValue>[K]>
}[keyof Dispatcher]

type McdocIDTestMapBase<Dispatcher, TestDispatcher, UnknownValue> = TestMembers<Dispatcher, TestDispatcher> & UnknownKey<UnknownValue>

/**
 * A mapping of dispatcher IDs to their corresponding value types.
 * 
 * Also supports unknown namespaced IDs.
 * 
 * Must specify at least one key.
 * 
 * ----
 * 
 * Disclaimers:
 * - Do not reference an ID multiple times. Multiple keys for the same ID (e.g. `acacia_button` and `minecraft:acacia_button`) will not cause a Typescript error due to limitations, but will cause an error in-game.
 * - Unknown IDs will not satisfy the Typed requirement of specifying at least one key, so either a known key must be also specified or `as any` must be placed at the end of the object.
 */
export type McdocIDTestMap<Dispatcher, TestDispatcher, UnknownValue> = Partial<McdocIDTestMapBase<Dispatcher, TestDispatcher, UnknownValue>> & {
  [K in keyof TestMembers<Dispatcher, TestDispatcher>]-?: Record<K, McdocIDTestMapBase<Dispatcher, TestDispatcher, UnknownValue>[K]>
}[keyof TestMembers<Dispatcher, TestDispatcher>]

type McdocNegatableIDMapBase<Dispatcher, UnknownValue> = MemberModifiers<Dispatcher> & UnknownNegatableKey<UnknownValue>

/**
 * A mapping of dispatcher IDs to their corresponding value types, with support for negated keys that equal an empty object.
 * 
 * Also supports unknown namespaced IDs and negated unknown namespaced IDs.
 * 
 * Must specify at least one key.
 * 
 * ----
 * 
 * Disclaimers:
 * - Do not reference an ID multiple times. Multiple keys for the same ID (e.g. `acacia_button` and `minecraft:acacia_button` and `!acacia_button`) will not cause a Typescript error due to limitations, but will cause an error in-game.
 * - Unknown IDs will not satisfy the Typed requirement of specifying at least one key, so either a known key must be also specified or `as any` must be placed at the end of the object.
 * - The object type will allow non-negated Unknown IDs specified to an empty object, this is due to a types limitation, but will cause an error in-game.
 */
export type McdocNegatableIDMap<Dispatcher, UnknownValue> = Partial<McdocNegatableIDMapBase<Dispatcher, UnknownValue>> & {
  [K in keyof MemberModifiers<Dispatcher>]-?: Record<K, McdocNegatableIDMapBase<Dispatcher, UnknownValue>[K]>
}[keyof MemberModifiers<Dispatcher>]

export type Enumerate<
  N extends number,
  Acc extends number[] = [],
> = ( number extends N
  ? number // Guard against wide 'number'
  : Acc["length"] extends N
    ? Acc[number]
    : Enumerate<N, [...Acc, Acc["length"]]>
)

export type BuildNeverTuple<N extends number, T extends never[] = []> = (
  number extends N
    ? never[] // Guard against wide 'number'
    : T['length'] extends N
      ? T
      : BuildNeverTuple<N, [...T, never]>
)

export type Increment<N extends number> = (
  number extends N
    ? number // Guard against wide 'number'
    : [...BuildNeverTuple<N>, never]['length'] & number
)

/**
 * `0..`
 *
 * Can be made exclusive of zero via `Exclude<PositiveNumber<N>, 0>`
 */
export type PositiveNumber<T extends number> = (
  number extends T
    ? never
    : `${T}` extends `-${string}`
        ? never
        : T
)

/**
 * `..<0`; Cannot be zero nor above zero.
 *
 * Can be made inclusive via `NegativeNumber<N> | 0`
 */
export type NegativeNumber<T extends number> = (
  number extends T
    ? never
    : `${T}` extends `-${string}`
      ? T
      : never
)

/** 
 * No decimal allowed.
 */
export type WholeNumber<T extends number> = (
  number extends T
    ? never
    : `${T}` extends `${string}.${string}`
      ? never
      : T
)

/**
 * `0..` & no decimal allowed.
 * 
 * Can be made exclusive of zero via `Exclude<PositiveWholeNumber<N>, 0>`
 */
export type PositiveWholeNumber<N extends number> = (
  PositiveNumber<N> extends never
    ? never
    : WholeNumber<N> extends never
      ? never
      : N
)

/**
 * `..-1` & no decimal allowed.
 * 
 * Can include zero via `NegativeWholeNumber<N> | 0`
 */
export type NegativeWholeNumber<T extends number> = (
  number extends T
    ? never
    : `${T}` extends `${string}.${string}`
      ? never
      : `${T}` extends `-${string}`
        ? T
        : never
)

/**
 * `0<..<1`; Cannot be zero nor one, below zero, nor above one. 
 *
 * Can be made inclusive by adding unioned `0`/`1` literals. (eg. `PositiveFraction<N> | 0 | 1`)
 */
export type PositiveFraction<T extends number> = (
  number extends T
    ? never
    : `${T}` extends `0.${string}`
        ? T
        : never
)

/**
 * `-1<..<0`; Cannot be negative one nor zero, below negative one, nor above zero. 
 *
 * Can be made inclusive by adding unioned `-1`/`0` literals. (eg. `NegativeFraction<N> | -1 | 0`)
 */
export type NegativeFraction<T extends number> = (
  number extends T
    ? never
    : `${T}` extends `-0.${string}`
        ? T
        : never
)

/**
 * Converts a positive numeric literal to its negative counterpart.
 * Example: ToNegative<5> -> -5
 */
export type ToNegative<T extends number> = (
  T extends 0
    ? 0
    : `-${T}` extends `${infer N extends number}`
      ? N
      : never
)

/**
 * Checks if a number literal is negative by checking its string representation.
 */
export type IsNegative<N extends number> = `${N}` extends `-${string}` ? true : false

/**
 * Gets the absolute value of a number.
 */
export type Abs<N extends number> = `${N}` extends `-${infer U extends number}` ? U : N

/**
 * Creates a union of numbers from 0 to N-1.
 */
export type RangeTo<N extends number> = Enumerate<N>

/**
 * Generates a union of numbers between two positive integers (inclusive).
 */
export type PositiveRange<Start extends number, End extends number> = Exclude<Enumerate<Increment<End>>, Enumerate<Start>>

/**
 * The core logic for NBTInt<{ min: -5, max: 2 }>
 */
export type SmartRange<Min extends number, Max extends number> = (
  IsNegative<Min> extends true
    ? IsNegative<Max> extends true
      ? ToNegative<PositiveRange<Abs<Max>, Abs<Min>>>
      : ToNegative<PositiveRange<1, Abs<Min>>> | 0 | PositiveRange<1, Max>
    :
      PositiveRange<Min, Max>
)

export type AllowConst<T> = T | Readonly<T>

export type RemoveFirst<T extends any[]> = T extends [any, ...infer Rest] ? Rest : []

export type BuildTuple<T, Length extends number, Accumulator extends any[] = []> = (
  Accumulator['length'] extends Length
    ? Accumulator
    : BuildTuple<T, Length, [...Accumulator, T]>
)

type DirectiveObjectEntries<T> = {
  [K in keyof T]-?: { key: K, value: Exclude<T[K], undefined> }
}[keyof T][]

export function objectEntries<T extends object>(obj: T) {
  return Object.entries(obj).map(([k, v]) => ({ key: k, value: v })) as DirectiveObjectEntries<T>
}

export type ArrayLengthMutationKeys = 'splice' | 'push' | 'pop' | 'shift' | 'unshift' | 'reverse' | 'sort'

export type FixedLengthArray<
  T extends Array<unknown>,
  N extends number = T['length'],
> = Omit<T, ArrayLengthMutationKeys> & { readonly length: N }

export type Writeable<T> = { -readonly [P in keyof T]: T[P] }

export type DeepWriteable<T> = { -readonly [P in keyof T]: DeepWriteable<T[P]> }

// <binary-extensions> (generated by scripts/generate-binary-extensions.ts, do not edit)
export const BINARY_EXTENSIONS_SET = new Set([
  '3dm',
  '3ds',
  '3g2',
  '3gp',
  '7z',
  'a',
  'aac',
  'adp',
  'afdesign',
  'afphoto',
  'afpub',
  'ai',
  'aif',
  'aiff',
  'alz',
  'ape',
  'apk',
  'appimage',
  'ar',
  'arj',
  'asf',
  'au',
  'avi',
  'bak',
  'baml',
  'bh',
  'bin',
  'bk',
  'bmp',
  'btif',
  'bz2',
  'bzip2',
  'cab',
  'caf',
  'cgm',
  'class',
  'cmx',
  'cpio',
  'cr2',
  'cr3',
  'cur',
  'dat',
  'dcm',
  'dds',
  'deb',
  'dex',
  'djvu',
  'dll',
  'dmg',
  'dng',
  'doc',
  'docm',
  'docx',
  'dot',
  'dotm',
  'dra',
  'DS_Store',
  'dsk',
  'dts',
  'dtshd',
  'dvb',
  'dwg',
  'dxf',
  'dylib',
  'ecelp4800',
  'ecelp7470',
  'ecelp9600',
  'egg',
  'eol',
  'eot',
  'epub',
  'exe',
  'f4v',
  'fbs',
  'fh',
  'fla',
  'flac',
  'flatpak',
  'fli',
  'flv',
  'fpx',
  'fst',
  'fvt',
  'g3',
  'gh',
  'gif',
  'graffle',
  'gz',
  'gzip',
  'h261',
  'h263',
  'h264',
  'icns',
  'ico',
  'ief',
  'img',
  'ipa',
  'iso',
  'jar',
  'jpeg',
  'jpg',
  'jpgv',
  'jpm',
  'jxr',
  'key',
  'ktx',
  'lha',
  'lib',
  'lvp',
  'lz',
  'lzh',
  'lzma',
  'lzo',
  'm3u',
  'm4a',
  'm4v',
  'mar',
  'mdi',
  'mht',
  'mid',
  'midi',
  'mj2',
  'mka',
  'mkv',
  'mmr',
  'mng',
  'mobi',
  'mov',
  'movie',
  'mp3',
  'mp4',
  'mp4a',
  'mpeg',
  'mpg',
  'mpga',
  'msi',
  'msp',
  'mxu',
  'nef',
  'npx',
  'numbers',
  'nupkg',
  'o',
  'odp',
  'ods',
  'odt',
  'oga',
  'ogg',
  'ogv',
  'otf',
  'ott',
  'p12',
  'pages',
  'pbm',
  'pcx',
  'pdb',
  'pdf',
  'pea',
  'pfx',
  'pgm',
  'pic',
  'png',
  'pnm',
  'pot',
  'potm',
  'potx',
  'ppa',
  'ppam',
  'ppm',
  'pps',
  'ppsm',
  'ppsx',
  'ppt',
  'pptm',
  'pptx',
  'psd',
  'pya',
  'pyc',
  'pyo',
  'pyv',
  'qt',
  'rar',
  'ras',
  'raw',
  'resources',
  'rgb',
  'rip',
  'rlc',
  'rmf',
  'rmvb',
  'rpm',
  'rtf',
  'rz',
  's3m',
  's7z',
  'scpt',
  'sgi',
  'shar',
  'snap',
  'sil',
  'sketch',
  'slk',
  'smv',
  'snk',
  'so',
  'sqlite',
  'sqlite3',
  'stl',
  'suo',
  'sub',
  'swf',
  'tar',
  'tbz',
  'tbz2',
  'tga',
  'tgz',
  'thmx',
  'tif',
  'tiff',
  'tlz',
  'ttc',
  'ttf',
  'txz',
  'udf',
  'uvh',
  'uvi',
  'uvm',
  'uvp',
  'uvs',
  'uvu',
  'viv',
  'vob',
  'war',
  'wasm',
  'wav',
  'wax',
  'wbmp',
  'wdp',
  'weba',
  'webm',
  'webp',
  'whl',
  'wim',
  'wm',
  'wma',
  'wmv',
  'wmx',
  'woff',
  'woff2',
  'wrm',
  'wvx',
  'xbm',
  'xif',
  'xla',
  'xlam',
  'xls',
  'xlsb',
  'xlsm',
  'xlsx',
  'xlt',
  'xltm',
  'xltx',
  'xm',
  'xmind',
  'xpi',
  'xpm',
  'xwd',
  'xz',
  'z',
  'zip',
  'zipx',
] as const)

export type BinaryExtension = SetType<typeof BINARY_EXTENSIONS_SET>
// </binary-extensions>
