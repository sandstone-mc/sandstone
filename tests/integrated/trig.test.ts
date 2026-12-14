import { expect } from 'bun:test'
import { test } from './__setup'
import { Float, NBT } from '../../dist/exports/index.js'
import stdlibSin from '@stdlib/math/base/special/sin'
import stdlibCos from '@stdlib/math/base/special/cos'

/**
 * Locks in the accuracy of the default `math.sine` / `math.cosine`.
 *
 * The default corrects MC's built-in lookup with the discarded angle. Over a
 * dense sweep to ±500 rad it should stay within a float32 ulp of the
 * correctly-rounded value; the tolerance leaves a little headroom for a second
 * ulp.
 */

const STORAGE = 'integrated_tests:trig_accuracy'
const f = Math.fround
const TOLERANCE = f(2.5e-7)

/** Dense sweep reaching ±500 rad. */
const SAMPLES = Array.from({ length: 401 }, (_, i) => -500 + i * (1000 / 400))

export function registerTrigTests() {
  test('TrigAccuracy', 'trig_accuracy',
    (create, pack) => create(() => {
      const { Test, _ } = pack
      const input = pack.Data('storage', STORAGE, 'input')

      const refSin = SAMPLES.map((angle, i) => {
        const dp = pack.Data('storage', STORAGE, `ref_sin_${i}`)
        dp.set(NBT.float(f(stdlibSin(f(angle)))))
        return dp
      })
      const refCos = SAMPLES.map((angle, i) => {
        const dp = pack.Data('storage', STORAGE, `ref_cos_${i}`)
        dp.set(NBT.float(f(stdlibCos(f(angle)))))
        return dp
      })

      const sinProvider = _.Math(Float, (math) => {
        const x = math.float(input)
        math.return(math.sine(x))
      }).toProvider()
      const cosProvider = _.Math(Float, (math) => {
        const x = math.float(input)
        math.return(math.cosine(x))
      }).toProvider()

      const sinOuts: any[] = []
      const cosOuts: any[] = []
      SAMPLES.forEach((angle, i) => {
        input.set(NBT.float(angle))

        const s = pack.Data('storage', STORAGE, `sin_${i}`); sinOuts.push(s)
        const c = pack.Data('storage', STORAGE, `cos_${i}`); cosOuts.push(c)

        pack.commands.data.modify(s).set.compute.default().float(sinProvider)
        pack.commands.data.modify(c).set.compute.default().float(cosProvider)
      })

      /** `max_i |computed_i - reference_i|` over the sweep. */
      const peak = (key: string, outs: any[], refs: any[]) => {
        const dp = pack.Data('storage', STORAGE, key)
        pack.commands.data.modify(dp).set.compute.default().float(
          _.Math(Float, (math) => {
            const errors = outs.map((computed, i) => math.abs(
              math.subtract(math.float(computed), math.float(refs[i])),
            ))
            math.return(math.max(errors))
          }).toProvider(),
        )
        return dp
      }

      const peakSin = peak('peak_sin', sinOuts, refSin)
      const peakCos = peak('peak_cos', cosOuts, refCos)

      // One combined peak to assert on — a single predicate keeps the test
      // flow flat.
      const peakAll = pack.Data('storage', STORAGE, 'peak_all')
      pack.commands.data.modify(peakAll).set.compute.default().float(
        _.Math(Float, (math) => {
          const errors = [
            ...sinOuts.map((computed, i) => math.abs(
              math.subtract(math.float(computed), math.float(refSin[i])),
            )),
            ...cosOuts.map((computed, i) => math.abs(
              math.subtract(math.float(computed), math.float(refCos[i])),
            )),
          ]
          math.return(math.max(errors))
        }).toProvider(),
      )

      Test.log(
        `trig peak |error| over ${SAMPLES.length} angles in [-500, 500] rad`,
        'info',
        { sin: peakSin, cos: peakCos, combined: peakAll },
      )

      const tolerance = pack.Predicate('trig_accuracy_tolerance', {
        type: 'float_value_check',
        value: { type: 'minecraft:storage', storage: STORAGE, path: 'peak_all' },
        test: { max: TOLERANCE },
      })

      _.if(tolerance, () => Test.succeed())
        .else(() => Test.fail({ text: 'trig accuracy exceeded tolerance', color: 'red' }))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    },
  )
}
