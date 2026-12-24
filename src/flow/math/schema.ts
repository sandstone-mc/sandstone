import type { Float, Integer } from './ast/handles'
import type { SandstoneMath } from './SandstoneMath'
import type { DataPointClass, IntegerDataPointClass } from '../../variables/Data'
import type { DataPointPickClass } from '../../core/Macro'
import type { Score } from '../../variables/Score'
import type { NBTFloatNumber, NBTIntNumber } from './input'

export type MathOutputsSchema =
  | typeof Float
  | typeof Integer
  | { readonly [K: string]: typeof Float | typeof Integer }

export type MathSchemaValue<R> =
  R extends Float | typeof Float ? Float :
  R extends Integer | typeof Integer ? Integer :
  R extends Record<string, typeof Float | typeof Integer | Float | Integer>
    ? { [K in keyof R]: R[K] extends typeof Float | Float ? Float : R[K] extends typeof Integer | Integer ? Integer : never }
    : never

export type _Math<R = MathOutputsSchema> = SandstoneMath<R>

export type MathInputs = readonly (Float | Integer)[]

export type ExpandInputs<T> = {
  [K in keyof T]: T[K] extends Float
    ? Float | number | DataPointClass | DataPointPickClass | NBTFloatNumber
    : T[K] extends Integer
      ? Integer | IntegerDataPointClass | Score | NBTIntNumber
      : T[K]
}
