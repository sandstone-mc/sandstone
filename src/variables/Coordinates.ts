import type { GlobalFloat, GlobalOrRelativeOrLocalFloat, LocalFloat, NBTSerializable, RelativeFloat } from 'sandstone/arguments'
import { AllowConst, BuildTuple, FixedLengthArray, Writeable } from 'sandstone/utils'

type Plane = 'local' | 'relative' | 'global'

type VectorString<T extends readonly unknown[]> =
  T extends readonly [infer Component extends string | number, ...infer Rest extends readonly unknown[]]
    ? `${Component}${Rest extends readonly [] ? '' : ` ${VectorString<Rest>}`}`
    : ''

/** A root class that can be used to defined a N-dimension vector */
export class VectorClass<T extends AllowConst<GlobalOrRelativeOrLocalFloat[]> = [GlobalOrRelativeOrLocalFloat, GlobalOrRelativeOrLocalFloat, GlobalOrRelativeOrLocalFloat]> implements NBTSerializable {
  readonly values: FixedLengthArray<Writeable<T>>

  readonly planes: FixedLengthArray<Plane[], T['length']>

  readonly components: FixedLengthArray<number[], T['length']>

  static getPlane(component: GlobalFloat): 'global'
  static getPlane(component: RelativeFloat): 'relative'
  static getPlane(component: LocalFloat): 'local'
  static getPlane(component: GlobalOrRelativeOrLocalFloat): Plane
  static getPlane(component: GlobalOrRelativeOrLocalFloat) {
    if (typeof component === 'number') return 'global'
    const first = component[0]
    if (first === '^') return 'local'
    if (first === '~') return 'relative'
    return 'global'
  }

  static getPrefix(component: GlobalFloat): ''
  static getPrefix(component: RelativeFloat): '~'
  static getPrefix(component: LocalFloat): '^'
  static getPrefix(component: GlobalOrRelativeOrLocalFloat): '^' | '~' | ''
  static getPrefix(component: GlobalOrRelativeOrLocalFloat) {
    if (typeof component === 'number') return ''
    const first = component[0]
    if (first === '^') return '^'
    if (first === '~') return '~'
    return ''
  }

  static planePrefix(plane: 'global'): ''
  static planePrefix(plane: 'relative'): '~'
  static planePrefix(plane: 'local'): '^'
  static planePrefix(plane: Plane): '^' | '~' | ''
  static planePrefix(plane: Plane) {
    switch (plane) {
      case 'global': return ''
      case 'relative': return '~'
      case 'local': return '^'
    }
  }

  static getComponent(component: GlobalOrRelativeOrLocalFloat) {
    if (typeof component === 'number') {
      return component
    }
    const plane = VectorClass.getPlane(component)
    if (plane === 'global') {
      return Number(component)
    }
    const comp = component.slice(1)
    return comp === '' ? 0 : Number(comp)
  }

  constructor(values: T) {
    this.values = [...values] as unknown as FixedLengthArray<Writeable<T>>

    this.planes = new Proxy(this.values, {
      get: (vector, access) => {
        if (typeof access === 'string' && access !== '') {
          const component = Number(access)
          if (Number.isFinite(component)) {
            return VectorClass.getPlane(vector[component])
          }
        }
        return vector.map(VectorClass.getPlane)[access as never]
      },
      set: (vector, property, plane) => {
        if (typeof property === 'string' && property !== '') {
          const component = Number(property)
          if (Number.isFinite(component)) {
            const prefix = VectorClass.planePrefix(plane as Plane)

            if (prefix === undefined) {
              throw new Error(`VectorClass#planes only supports the planes \`global\`, \`local\`, or \`relative\`. Not \`${plane}\`.`)
            }

            const currentPlane = VectorClass.getPlane(vector[component])

            if (currentPlane === plane) {
              return false
            }
            if (currentPlane === 'global') {
              vector[component] = `${prefix}${vector[component] as number}` as GlobalOrRelativeOrLocalFloat
              return true
            }
            vector[component] = `${prefix}${(vector[component] as string).slice(1)}` as GlobalOrRelativeOrLocalFloat
            return true
          }
        }
        throw new Error('VectorClass#planes can only be written per-component.')
      }
    }) as unknown as FixedLengthArray<Plane[], T['length']>

    this.components = new Proxy(this.values, {
      get: (vector, access) => {
        if (typeof access === 'string' && access !== '') {
          const component = Number(access)
          if (Number.isInteger(component) && component >= 0 && component < vector.length) {
            return VectorClass.getComponent(vector[component])
          }
        }
        return vector.map(VectorClass.getComponent)[access as never]
      },
      set: (vector, property, value) => {
        if (typeof property === 'string' && property !== '') {
          const component = Number(property)
          if (Number.isInteger(component) && component >= 0 && component < vector.length) {
            if (typeof value !== 'number') {
              throw new Error(`VectorClass#components only supports numbers. Not \`${typeof value}\` / \`${value?.constructor?.name}\`.`)
            }
            if (VectorClass.getComponent(vector[component]) === value) {
              return false
            }
            const plane = VectorClass.getPlane(vector[component])

            if (plane === 'global') {
              vector[component] = value
              return true
            }
            vector[component] = `${plane === 'relative' ? '~' : '^'}${value}` as GlobalOrRelativeOrLocalFloat
            return true
          }
        }
        throw new Error('VectorClass#components can only be written per-component.')
      }
    }) as unknown as FixedLengthArray<number[], T['length']>
  }

  toString() {
    return this.values.join(' ')
  }

  toFixed() {
    return this.components.map((component, i) => `${
      VectorClass.planePrefix(this.planes[i])}${
      Number.isInteger(component) ? component.toFixed(1) : component
    }`).join(' ') as VectorString<T>
  }

  toJSON() {
    return this.toString()
  }

  toNBT() {
    return `'${this.toString()}'`
  }

  [Symbol.iterator](): Iterator<T[0]> {
    return this.values[Symbol.iterator]()
  }

  static subtractedFrom<
    V extends GlobalOrRelativeOrLocalFloat[],
    B extends GlobalOrRelativeOrLocalFloat[],
  >(
    a: VectorClass<V>,
    b: VectorClass<B> | B
  ) {
    return combineVectorComponents(
      'subtractedFrom',
      'subtract',
      (aComponent, bComponent, i) => `Attempted to subtract ${bComponent} from ${aComponent} (a[${i}]).`,
      a,
      b,
      (aComponent, bComponent) => aComponent - bComponent,
    )
  }

  static addedTo<
    V extends GlobalOrRelativeOrLocalFloat[],
    B extends GlobalOrRelativeOrLocalFloat[],
  >(
    a: VectorClass<V>,
    b: VectorClass<B> | B
  ) {
    return combineVectorComponents(
      'addedTo',
      'add',
      (aComponent, bComponent, i) => `Attempted to add ${bComponent} to ${aComponent} (a[${i}]).`,
      a,
      b,
      (aComponent, bComponent) => aComponent + bComponent,
    )
  }

  static multipliedBy<
    V extends GlobalOrRelativeOrLocalFloat[],
    B extends GlobalOrRelativeOrLocalFloat[],
  >(
    a: VectorClass<V>,
    b: VectorClass<B> | B
  ) {
    return combineVectorComponents(
      'multipliedBy',
      'multiply',
      (aComponent, bComponent, i) => `Attempted to multiply ${aComponent} (a[${i}]) by ${bComponent}.`,
      a,
      b,
      (aComponent, bComponent) => aComponent * bComponent,
    )
  }

  static dividedBy<
    V extends GlobalOrRelativeOrLocalFloat[],
    B extends GlobalOrRelativeOrLocalFloat[],
  >(
    a: VectorClass<V>,
    b: VectorClass<B> | B
  ) {
    return combineVectorComponents(
      'dividedBy',
      'divide',
      (aComponent, bComponent, i) => `Attempted to divide ${aComponent} (a[${i}]) by ${bComponent}.`,
      a,
      b,
      (aComponent, bComponent) => aComponent / bComponent,
    )
  }

  /**
   * Convert absolute base coordinates to relative coordinates using an absolute anchor as the origin.
   * 
   * (subtracts an absolute vector (anchor) from another absolute vector (base) and returns the result in relative (~))
   */
  static relativeTo<V extends GlobalFloat[]>(
    base: VectorClass<V>,
    anchor: AllowConst<BuildTuple<number, V['length']>> | VectorClass<BuildTuple<GlobalFloat, V['length']>>
  ) {
    const anchorComponents = anchor instanceof VectorClass
      ? anchor.components as readonly number[]
      : anchor as readonly number[]

    const newVector = (base.components as readonly number[]).map((component, i) => component - anchorComponents[i])

    return new VectorClass(
      newVector.map((component): RelativeFloat => `~${component}`) as BuildTuple<RelativeFloat, V['length']>
    )
  }

  /**
   * Convert relative base coordinates into absolute coordinates using an absolute origin.
   * 
   * (adds a relative (~) vector (base) to an absolute vector (origin) and returns the result in absolute)
   */
  static fromRelative<V extends RelativeFloat[]> (
    base: VectorClass<V>,
    origin: AllowConst<BuildTuple<number, V['length']>> | VectorClass<BuildTuple<GlobalFloat, V['length']>>,
  ) {
    const originComponents = origin instanceof VectorClass
      ? origin.components as readonly number[]
      : origin as readonly number[]

    const newVector = (base.components as readonly number[]).map((component, i) => component + originComponents[i])

    return new VectorClass(
      newVector.map((component): GlobalFloat => `${component}`) as BuildTuple<GlobalFloat, V['length']>
    )
  }
}

function combineVectorComponents<
  V extends GlobalOrRelativeOrLocalFloat[],
  B extends GlobalOrRelativeOrLocalFloat[],
>(
  method: string,
  verb: string,
  describeIncompatiblePlane: (aComponent: GlobalOrRelativeOrLocalFloat, bComponent: GlobalOrRelativeOrLocalFloat, index: number) => string,
  a: VectorClass<V>,
  b: VectorClass<B> | B,
  operation: (aComponent: number, bComponent: number) => number,
) {
  if (b instanceof VectorClass ? b.values.length > a.values.length : b.length > a.values.length) {
    throw new Error(`[VectorClass#${method}] Attempted to ${verb} with in-balanced components`)
  }

  const aComponents = a.components
  const bValues = b instanceof VectorClass ? b.values : b
  const bPlanes = b instanceof VectorClass ? b.planes : bValues.map(VectorClass.getPlane)
  const bComponents = b instanceof VectorClass ? b.components : bValues.map(VectorClass.getComponent)

  const components: GlobalOrRelativeOrLocalFloat[] = []

  for (let i = 0; i < a.values.length; i += 1) {
    const aComponent = a.values[i]
    const bComponent = bValues[i]

    if (bComponent === undefined) {
      components.push(aComponent)
      continue
    }

    const plane = a.planes[i]
    if (plane !== bPlanes[i]) {
      throw new Error(`[VectorClass#${method}] ${describeIncompatiblePlane(aComponent, bComponent, i)} Incompatible plane.`)
    }

    const component = operation(aComponents[i], bComponents[i])
    const prefix = VectorClass.planePrefix(plane)

    components.push(`${prefix}${plane === 'global' || component !== 0 ? component : ''}` as GlobalOrRelativeOrLocalFloat)
  }

  return new VectorClass(components as BuildTuple<GlobalOrRelativeOrLocalFloat, V['length']>)
}

// SHORTCUTS

type Tuple<T> = readonly [T, ...T[]]
type MappedArray<T, U> = { [key in keyof T]: U }

/**
 * Transforms a number into an absolute coordinate.
 *
 * @example
 *
 * abs(0) => '0'
 *
 * abs(5.5) => '5.5'
 *
 * @alias {@link absolute}
 * @see {@link relative} for relative coordinates (e.g. `~10`)
 * @see {@link local} for local coordinates (e.g. `^10`)
 */
export function absolute<T extends number>(coordinate?: T): `${T}`

/**
 * Transforms numbers into absolute coordinates.
 *
 * @example
 *
 * abs(0, 0, 0) => VectorClass<['0', '0', '0']>
 *
 * abs(0, 180) => VectorClass<['0', '180']>
 *
 * abs(-1, 10, 5) => VectorClass<['-1', '10', '5']>
 *
 * @alias {@link absolute}
 * @see {@link relative} for relative coordinates (e.g. `~10`)
 * @see {@link local} for local coordinates (e.g. `^10`)
 */
export function absolute<T extends Tuple<number>>(...coordinates: T): VectorClass<MappedArray<T, `${number}`>>

export function absolute<T extends Tuple<number>>(...coordinates: T): `${T[0]}`| VectorClass<MappedArray<T, `${number}`>> {
  if (coordinates.length === 1) {
    return coordinates[0].toString() as `${T[0]}`
  }

  return new VectorClass(coordinates as unknown as MappedArray<T, `${number}`>)
}

/**
 * Transforms numbers into relative coordinates, using the tilde notation `~`.
 *
 * @example
 *
 * rel() => VectorClass<['~', '~', '~']>
 *
 * rel(0, 0, 0) => VectorClass<['~', '~', '~']>
 *
 * rel(0, 180) => VectorClass<['~', '~180']>
 *
 * rel(-1, 10, 5) => VectorClass<['~-1', '~10', '~5']>
 *
 * @alias {@link relative}
 * @see {@link absolute} for absolute coordinates (e.g. `10`)
 * @see {@link local} for local coordinates (e.g. `^10`)
 */
export function relative<T extends [0, 0, 0]>(): VectorClass<MappedArray<T, '~'>>

/**
 * Transforms a number into a relative coordinate, using the tilde notation `~`.
 *
 * @example
 *
 * rel(0) => '~'
 *
 * rel(5.5) => '~5.5'
 *
 * rel(-1) => '~-1'
 *
 * @alias {@link relative}
 * @see {@link absolute} for absolute coordinates (e.g. `10`)
 * @see {@link local} for local coordinates (e.g. `^10`)
 */
export function relative<T extends number>(coordinate: T): `~${T}`

/**
 * Transforms numbers into relative coordinates, using the tilde notation `~`.
 *
 * @example
 *
 * rel() => VectorClass<['~', '~', '~']>
 *
 * rel(0, 0, 0) => VectorClass<['~', '~', '~']>
 *
 * rel(0, 180) => VectorClass<['~', '~180']>
 *
 * rel(-1, 10, 5) => VectorClass<['~-1', '~10', '~5']>
 *
 * @alias {@link relative}
 * @see {@link absolute} for absolute coordinates (e.g. `10`)
 * @see {@link local} for local coordinates (e.g. `^10`)
 */
export function relative<T extends Tuple<number>>(...coordinates: T): VectorClass<MappedArray<T, `~${number | ''}`>>

export function relative<T extends Tuple<number>>(...coordinates: T): '~' | `~${T[0]}`| VectorClass<MappedArray<T, `~${number | ''}`>> {
  if (coordinates.length === 0) {
    return new VectorClass(['~', '~', '~'] as unknown as MappedArray<T, `~${number | ''}`>)
  }

  if (coordinates.length === 1) {
    return `~${coordinates[0]}` as `~${T[0]}`
  }

  return new VectorClass(coordinates.map((coord) => `~${coord || ''}`) as unknown as MappedArray<T, `~${number | ''}`>)
}

/**
 * Transforms numbers into local coordinates, using the caret notation `^`.
 *
 * First coordinate is leftward, second is upward, third is frontward.
 *
 * @example
 *
 * loc() => ['^', '^', '^']
 *
 * loc(0, 0, 0) => ['^', '^', '^']
 *
 * loc(0, 180, 0) => ['^', '^180', '^']
 *
 * loc(-1, 10, 5) => ['^-1', '^10', '^5']
 *
 * @alias {@link local}
 * @see {@link absolute} for absolute coordinates (e.g. `10`)
 * @see {@link relative} for relative coordinates (e.g. `~10`)
 */
export function local<T extends [0, 0, 0]>(): VectorClass<MappedArray<T, '^'>>

/**
 * Transforms a number into a local coordinate, using the caret notation `^`.
 *
 * @example
 *
 * loc(0) => '^'
 *
 * loc(5.5) => '^5.5'
 *
 * loc(-1) => '^-1'
 *
 * @alias {@link local}
 * @see {@link absolute} for absolute coordinates (e.g. `10`)
 * @see {@link relative} for relative coordinates (e.g. `~10`)
 */
export function local<T extends number>(coordinate: T): `^${T}`

/**
 * Transforms numbers into local coordinates, using the tilde notation `^`.
 *
 * First coordinate is leftward, second is upward, third is frontward.
 *
 * @example
 *
 * loc() => ['^', '^', '^']
 *
 * loc(0, 0, 0) => ['^', '^', '^']
 *
 * loc(0, 180, 0) => ['^', '^180', '^']
 *
 * loc(-1, 10, 5) => ['^-1', '^10', '^5']
 *
 * @alias {@link local}
 * @see {@link absolute} for absolute coordinates (e.g. `10`)
 * @see {@link relative} for relative coordinates (e.g. `~10`)
 */
export function local<T extends Tuple<number>>(...coordinates: T): VectorClass<MappedArray<T, `^${number | ''}`>>

export function local<T extends Tuple<number>>(...coordinates: T): `^${T[0]}` | VectorClass<MappedArray<T, `^${number | ''}`>> {
  if (coordinates.length === 0) {
    return new VectorClass(['^', '^', '^'] as unknown as MappedArray<T, '^'>)
  }

  if (coordinates.length === 1) {
    return `^${coordinates[0]}` as `^${T[0]}`
  }

  return new VectorClass(coordinates.map((coord) => `^${coord || ''}`) as unknown as MappedArray<T, `^${number | ''}`>)
}
