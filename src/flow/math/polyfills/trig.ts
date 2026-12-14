import pi from '@stdlib/constants/float64/pi'
import type { SandstoneMath } from '../Math'
import type { Float } from '../ast/handles'

const f = Math.fround

/** Entries in MC's sine table, spanning one full turn. */
const TABLE_SIZE = 65536

/** The lookup visits every `STRIDE`-th table entry. */
const STRIDE = 7

const TAU = 2 * pi

const BUF = new ArrayBuffer(4)
const U32 = new Uint32Array(BUF)
const F32 = new Float32Array(BUF)

/** The next float32 above `x` (x is positive here). */
const nextUp = (x: number): number => {
  F32[0] = x
  U32[0] += 1
  return F32[0]
}

/** Round a positive float32 to `bits` significant binary digits. */
const roundToSignificantBits = (x: number, bits: number): number => {
  const clear = 24 - bits
  F32[0] = x
  U32[0] = ((U32[0] + (1 << (clear - 1))) & ((0xFFFFFFFF << clear) >>> 0)) >>> 0
  return F32[0]
}

/** Radians per decimated index: the discarded-angle step. */
const STEP = (STRIDE * TAU) / TABLE_SIZE

/** `round(angle · INDEX_SCALE)` gives the nearest decimated entry. */
const INDEX_SCALE = f(TABLE_SIZE / (TAU * STRIDE))

/**
 * The argument fed back to the built-in so that `sin(index · ANGLE_SCALE)`
 * reads decimated entry `index`. MC truncates `index · ANGLE_SCALE · (N / TAU)`
 * toward zero, so `ANGLE_SCALE` must be the smallest float32 strictly ABOVE the
 * exact `1 / INDEX_SCALE`; otherwise that product falls just short of the entry
 * and the lookup reads the previous one.
 */
const ANGLE_SCALE = nextUp(f(STEP))

/**
 * The discarded angle is `x - index · STEP`. Forming `index · STEP` directly in
 * float32 loses up to half an ulp of the (large) index; the same order as the
 * discarded angle. So the step is split into a high term whose integer products
 * are EXACT in float32 plus a small remainder.
 *
 * Four significant bits keep `index · RESIDUAL_SCALE` exact for every index
 * below `2^20` (about ±700 rad at this stride).
 */
const RESIDUAL_SCALE = roundToSignificantBits(f(STEP), 4)

const RESIDUAL_BIAS = f(STEP - RESIDUAL_SCALE)


/** The raw `minecraft:sin` / `minecraft:cos` providers, supplied by the block. */
export type RawTrig = {
  sine: (angle: Float) => Float
  cosine: (angle: Float) => Float
}

/**
 * `x_k = round(x · INDEX_SCALE)` and `x − x_k`.
 */
const discard = (math: SandstoneMath, angle: Float) => {
  const index = math.round(math.multiply(angle, math.float(INDEX_SCALE)))
  const discarded = math.subtract(
    math.subtract(angle, math.multiply(index, math.float(RESIDUAL_SCALE))),
    math.multiply(index, math.float(RESIDUAL_BIAS)),
  )
  return { index, discarded }
}

export const buildSine = (math: SandstoneMath, angle: Float, raw: RawTrig): Float => {
  const { index, discarded } = discard(math, angle)
  return math.add(
    raw.sine(math.multiply(index, math.float(ANGLE_SCALE))),
    math.multiply(discarded, raw.cosine(angle)),
  )
}

export const buildCosine = (math: SandstoneMath, angle: Float, raw: RawTrig): Float => {
  const { index, discarded } = discard(math, angle)
  return math.subtract(
    raw.cosine(math.abs(math.multiply(index, math.float(ANGLE_SCALE)))),
    math.multiply(discarded, raw.sine(angle)),
  )
}
