import type { ColumnCoordinates, Coordinates, GlobalOrRelativeFloat, GlobalOrRelativeOrLocalFloat, Range, Rotation, STRUCTURE_MIRROR, STRUCTURE_ROTATION } from 'sandstone/arguments'
import type { SandstoneCore } from 'sandstone/core/sandstoneCore'
import { isMacroArgument, type MacroArgument } from '../core/Macro'
import { VectorClass } from './Coordinates'
// PARSERS

export function coordinatesParser(coordinates: undefined, sandstoneCore?: SandstoneCore): undefined
export function coordinatesParser<T>(
  coordinates: T,
): T extends Coordinates<boolean> ? VectorClass : T
export function coordinatesParser<T>(
  coordinates: T,
  sandstoneCore: SandstoneCore,
): T extends Coordinates<boolean> ? VectorClass : T
export function coordinatesParser<T>(
  coordinates: T,
  sandstoneCore?: SandstoneCore,
): any {
  if (coordinates === undefined) {
    return undefined
  }

  if (sandstoneCore && isMacroArgument(sandstoneCore, coordinates)) {
    return coordinates
  }

  if (coordinates instanceof VectorClass) {
    return coordinates
  }

  const components = typeof coordinates === 'string'
    ? coordinates.trim().split(/\s+/)
    : Array.isArray(coordinates)
      ? coordinates
      : null

  if (!components) {
    throw new Error(`[coordinatesParser] Unsupported coordinates ${coordinates}`)
  }

  if (components.length !== 3) {
    throw new Error(`[coordinatesParser] Unsupported vector size ${components.length}`)
  }

  return new VectorClass(components as GlobalOrRelativeOrLocalFloat[])
}

export function columnParser(coordinates: undefined, sandstoneCore?: SandstoneCore): undefined
export function columnParser<T>(
  coordinates: T,
): T extends ColumnCoordinates<boolean> ? VectorClass<[GlobalOrRelativeOrLocalFloat, GlobalOrRelativeOrLocalFloat]> : T
export function columnParser<T>(
  coordinates: T,
  sandstoneCore: SandstoneCore,
): T extends ColumnCoordinates<boolean> ? VectorClass<[GlobalOrRelativeOrLocalFloat, GlobalOrRelativeOrLocalFloat]> : T
export function columnParser<T>(
  coordinates: T,
  sandstoneCore?: SandstoneCore,
): any {
  if (coordinates === undefined) {
    return undefined
  }

  if (sandstoneCore && isMacroArgument(sandstoneCore, coordinates)) {
    return coordinates
  }

  if (coordinates instanceof VectorClass) {
    return coordinates
  }

  const components = typeof coordinates === 'string'
    ? coordinates.trim().split(/\s+/)
    : Array.isArray(coordinates)
      ? coordinates
      : null

  if (!components) {
    throw new Error(`[columnParser] Unsupported coordinates ${coordinates}`)
  }

  if (components.length !== 2) {
    throw new Error(`[columnParser] Unsupported vector size ${components.length}`)
  }

  return new VectorClass(components as GlobalOrRelativeOrLocalFloat[])
}

export function rotationParser(rotation: undefined, sandstoneCore?: SandstoneCore): undefined
export function rotationParser<T>(
  rotation: T,
): T extends Rotation<boolean> ? VectorClass<[GlobalOrRelativeFloat, GlobalOrRelativeFloat]> : T
export function rotationParser<T>(
  rotation: T,
  sandstoneCore: SandstoneCore,
): T extends Rotation<boolean> ? VectorClass<[GlobalOrRelativeFloat, GlobalOrRelativeFloat]> : T
export function rotationParser<T>(
  rotation: T,
  sandstoneCore?: SandstoneCore,
): any {
  if (rotation === undefined) {
    return undefined
  }

  if (sandstoneCore && isMacroArgument(sandstoneCore, rotation)) {
    return rotation
  }

  if (rotation instanceof VectorClass) {
    return rotation
  }

  const components = typeof rotation === 'string'
    ? rotation.trim().split(/\s+/)
    : Array.isArray(rotation)
      ? rotation
      : null

  if (!components || components.length !== 2) {
    throw new Error(`[rotationParser] Unsupported rotation ${rotation}`)
  }

  const vector = new VectorClass(components as GlobalOrRelativeFloat[])

  if (vector.planes.some(plane => plane === 'local')) {
    throw new Error(`[rotationParser] Local rotation does not exist, did you mean to use relative?`)
  }
  return vector
}

// Sanitize score values. null => '', Infinity => '', any number => itself
export const sanitizeValue = (
  core: SandstoneCore,
  value: MacroArgument | number | string | null | undefined,
): string => {
  if (value === undefined || value === null) {
    return ''
  }

  if (typeof value === 'string') {
    return value
  }

  if (isMacroArgument(core, value)) {
    return (value as MacroArgument).toMacro(core)
  }

  if (Number.isFinite(value)) {
    return value.toString()
  }

  // Value is Infinity or -Infinity
  return ''
}

// Returns the string representation of a range. [0, null] => '0..', [-Infinity, 5] => '..5', 8 => '8'
export const rangeParser = (core: SandstoneCore, range: Range<boolean> | MacroArgument): string => {
  if (Array.isArray(range)) {
    return `${sanitizeValue(core, range[0])}..${sanitizeValue(core, range[1])}`
  }
  return sanitizeValue(core, range)
}

export type StructureRotation = STRUCTURE_ROTATION | number | `${90 | 180 | 270}` | `-${90 | 180 | 270}`

export const structureRotationParser = (rotation?: StructureRotation | MacroArgument) => {
  if (!rotation) {
    return 'none'
  }

  if (typeof rotation === 'object') {
    return rotation
  }

  const numToLiteral = (angle: number): STRUCTURE_ROTATION => {
    /** biome-ignore format: excessive formatting */
    switch (angle) {
      case 0: return 'none'
      case 90: return 'clockwise_90'
      case 180: return '180'
      case 270: return 'counterclockwise_90'
      case -90: return 'counterclockwise_90'
      case -180: return '180'
      case -270: return 'clockwise_90'
      default: {
        if (!Number.isInteger(angle / 90)) {
          throw new Error('Structure rotation must be in increments of 90!')
        }

        // reduce the angle
        angle %= 360

        // force it to be the positive remainder, so that 0 <= angle < 360
        angle = (angle + 360) % 360

        // force into the minimum absolute value residue class, so that -180 < angle <= 180
        if (angle > 180) angle -= 360

        return numToLiteral(angle)
      }
    }
  }
  if (typeof rotation === 'number') {
    return numToLiteral(rotation)
  }

  if (rotation === 'clockwise_90' || rotation === 'counterclockwise_90') {
    return rotation
  }

  return numToLiteral(Number(rotation))
}

export type StructureMirror = STRUCTURE_MIRROR | '^x' | '^z' | 'x' | 'z' | boolean

export const structureMirrorParser = (mirror?: StructureMirror | MacroArgument): STRUCTURE_MIRROR => {
  if (typeof mirror === 'object') {
    return mirror.toMacro() as STRUCTURE_MIRROR
  }

  if (typeof mirror === 'string') {
    const lastCharacter = mirror.slice(0, -1)
    if (lastCharacter === 'x') {
      return 'left_right'
    }
    if (lastCharacter === 'z') {
      return 'front_back'
    }
    return mirror as STRUCTURE_MIRROR
  }
  if (mirror) {
    return 'left_right'
  }
  return 'none'
}

/**
 * Parses a target into a string representation.
 * If the target is a string, it is returned as is.
 * If the target has a `_toSelector` method, it is called to get the string representation.
 * If the target has a `toMacro` method, it is called to get the string representation.
 * Otherwise, the `toString` method is called to get the string representation.
 *
 * If the target is undefined, undefined is returned.
 * @param target The target to parse.
 * @returns The string representation of the target.
 */
export function targetParser(target: undefined): undefined
export function targetParser(target: any): string
export function targetParser(target: any): string | undefined {
  if (target === undefined) {
    return undefined
  }

  if (typeof target === 'string') {
    return target
  }
  if (target._toSelector) {
    return target._toSelector()
  }
  if (target.toMacro) {
    return target
  }
  return target.toString()
}

export function toFixedVector(vector: VectorClass<any>): string
export function toFixedVector<T>(value: T): T
export function toFixedVector(value: unknown) {
  return value instanceof VectorClass ? value.toFixed() : value
}
