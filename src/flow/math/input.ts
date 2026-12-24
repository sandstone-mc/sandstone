import { DataPointClass, IntegerDataPointClass } from '../../variables/Data'
import { DataPointPickClass } from '../../core/Macro'
import { Score } from '../../variables/Score'
import { NBTByte, NBTDouble, NBTFloat, NBTInt, NBTShort } from '../../variables/nbt/NBTs'
import type { SandstoneCore } from '../../core/sandstoneCore'
import type { MathKind } from './ast/MathExpressionNode'
import type { Float, Integer } from './ast/handles'
import {
  BaseHandle,
  floatFromDataPoint,
  floatFromFloat,
  floatFromInteger,
  floatFromLiteral,
  floatFromNBT,
  floatFromScore,
  integerFromDataPoint,
  integerFromFloat,
  integerFromInteger,
  integerFromLiteral,
  integerFromNBT,
  integerFromScore,
} from './ast/handles'
import { isNBTNumericOperand, nbtOperandKind } from './ast/nodes/leaves'

export type NBTIntNumber = NBTInt | NBTByte | NBTShort

export type NBTFloatNumber = NBTFloat | NBTDouble

export type NBTNumber = NBTIntNumber | NBTFloatNumber

export type MathInput = number | Float | Integer | DataPointClass | DataPointPickClass | Score | NBTNumber

function isDataPointLike(input: MathInput): input is DataPointClass | DataPointPickClass {
  return input instanceof DataPointClass
    || input instanceof DataPointPickClass
    || (typeof input === 'object' && input !== null && '_toDataPoint' in input)
}

function inferInputKind(input: MathInput): MathKind {
  if (isNBTNumericOperand(input)) return nbtOperandKind(input)
  if (input instanceof IntegerDataPointClass) return 'integer'
  if (input instanceof Score) return 'integer'
  if (input instanceof BaseHandle) return input.kind
  return 'float'
}

export function handleFromInput(core: SandstoneCore, input: MathInput, kind: 'float'): Float
export function handleFromInput(core: SandstoneCore, input: MathInput, kind: 'integer'): Integer
export function handleFromInput(core: SandstoneCore, input: MathInput): Float | Integer
export function handleFromInput(
  core: SandstoneCore,
  input: MathInput,
  kind?: MathKind,
): Float | Integer {
  const targetKind = kind ?? inferInputKind(input)

  if (input instanceof BaseHandle) {
    if (kind === undefined) return input as Float | Integer
    if (targetKind === 'float') {
      return input.kind === 'float'
        ? floatFromFloat(core, input as Float)
        : floatFromInteger(core, input as Integer)
    }
    return input.kind === 'integer'
      ? integerFromInteger(core, input as Integer)
      : integerFromFloat(core, input as Float)
  }

  if (typeof input === 'number') {
    return targetKind === 'integer'
      ? integerFromLiteral(core, input)
      : floatFromLiteral(core, input)
  }
  if (isNBTNumericOperand(input)) {
    return targetKind === 'integer'
      ? integerFromNBT(core, input)
      : floatFromNBT(core, input)
  }
  if (input instanceof Score) {
    return targetKind === 'integer'
      ? integerFromScore(core, input)
      : floatFromScore(core, input)
  }
  if (isDataPointLike(input)) {
    return targetKind === 'integer'
      ? integerFromDataPoint(core, input)
      : floatFromDataPoint(core, input)
  }

  throw new Error(
    `Math input: unrecognized input type ${
      (input as { constructor?: { name?: string } }).constructor?.name ?? typeof input
    }`,
  )
}
