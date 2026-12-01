import { expect } from 'bun:test'
import { test } from './__setup'
import { DataVariable, Float, Integer, NBT } from '../../dist/exports/index.js'
import chalk from 'chalk-template'

console.log(chalk`{blue [test]} Registered 8 Tests`)

/**
 * Math block loops — in the game, not just on paper.
 *
 * A loop's body is unrolled at compile time: the compiler counts the
 * iterations and inlines the body once per iteration. These tests
 * check that the number the provider computes is the number the loop
 * would have computed — that the unroll counts the right iterations
 * and folds the iterator's values in the right order.
 */
export function registerLoopTests() {
  test('LoopSum', 'math_loop_sum',
    (create, { Test, _ }) => create(() => {
      // Four iterations: 0 + 1 + 2 + 3 = 6, on top of the input.
      const dp = DataVariable(undefined, 'math_loop_sum_input')
      dp.set(NBT.float(10))

      const out = _.Math(Float, (math, v: Float) => {
        const acc = math.float(v)
        math.for([0, 3], 'iterate', (i) => {
          acc.add(i)
        })
        math.return(acc)
      })(dp).data()

      _.if(out.equals(NBT.float(16)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
  test('LoopInteger', 'math_loop_integer',
    (create, { Test, _ }) => create(() => {
      // The integer context — the sum is exact.
      const dp = DataVariable(undefined, 'math_loop_int_input')
      dp.set(NBT.int(10))

      const out = _.Math(Integer, (math, v: Integer) => {
        const acc = math.integer(v)
        math.for([0, 3], 'iterate', (i) => {
          acc.add(i)
        })
        math.return(acc)
      })(dp.integer()).data()

      _.if(out.equals(NBT.int(16)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
  test('LoopStep', 'math_loop_step',
    (create, { Test, _ }) => create(() => {
      // A step of two: 0 + 2 + 4 + 6 = 12.
      const dp = DataVariable(undefined, 'math_loop_step_input')
      dp.set(NBT.float(10))

      const out = _.Math(Float, (math, v: Float) => {
        const acc = math.float(v)
        math.for(0, (i) => i['<'](8), (i) => i['+='](2), (i) => {
          acc.add(i)
        })
        math.return(acc)
      })(dp).data()

      _.if(out.equals(NBT.float(22)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
  test('LoopWithIf', 'math_loop_with_if',
    (create, { Test, _ }) => create(() => {
      // The branch reads the loop's result: 10 + 6 = 16, which is
      // below both thresholds, so the chain falls through to the
      // else — and the else hands back the accumulator.
      const dp = DataVariable(undefined, 'math_loop_if_input')
      dp.set(NBT.float(10))

      const out = _.Math(Float, (math, v: Float) => {
        const acc = math.float(v)
        math.for([0, 3], 'iterate', (i) => {
          acc.add(i)
        })
        math.if(acc['>'](100), () => { math.return(math.float(1)) })
          .elseIf(acc['>'](50), () => { math.return(math.float(2)) })
          .else(() => { math.return(acc) })
      })(dp).data()

      _.if(out.equals(NBT.float(16)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
  test('LoopWithSwitch', 'math_loop_with_switch',
    (create, { Test, _ }) => create(() => {
      // The same, through a switch: 16 matches no case, so the
      // default gives the accumulator's value.
      const dp = DataVariable(undefined, 'math_loop_switch_input')
      dp.set(NBT.float(10))

      const out = _.Math(Float, (math, v: Float) => {
        const acc = math.float(v)
        math.for([0, 3], 'iterate', (i) => {
          acc.add(i)
        })
        math.switch(acc, [
          ['case', 99, () => { math.return(math.float(1)) }],
          ['default', () => { math.return(acc) }],
        ])
      })(dp).data()

      _.if(out.equals(NBT.float(16)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
  test('LoopInsideBranch', 'math_loop_inside_branch',
    (create, { Test, _ }) => create(() => {
      // A loop inside a branch — the branch's value is the loop's
      // result, and the other path is a different number.
      const dp = DataVariable(undefined, 'math_loop_in_branch_input')
      dp.set(NBT.float(10))

      const out = _.Math(Float, (math, v: Float) => {
        math.if(v['>'](0), () => {
          const acc = math.float(v)
          math.for([0, 3], 'iterate', (i) => {
            acc.add(i)
          })
          math.return(acc)
        }).else(() => { math.return(math.float(0)) })
      })(dp).data()

      _.if(out.equals(NBT.float(16)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
  test('LoopWithBranchInBody', 'math_loop_with_branch_in_body',
    (create, { Test, _ }) => create(() => {
      // A branch inside the loop body: the accumulator only advances
      // on the iterations whose condition holds. 0 and 1 add, 2 and 3
      // do not — so the input of 10 becomes 11.
      const dp = DataVariable(undefined, 'math_loop_branch_body_input')
      dp.set(NBT.float(10))

      const out = _.Math(Float, (math, v: Float) => {
        const acc = math.float(v)
        math.for([0, 3], 'iterate', (i) => {
          math.if(i['<'](2), () => { acc.add(i) })
        })
        math.return(acc)
      })(dp).data()

      _.if(out.equals(NBT.float(11)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
  test('LoopWithSwitchInBody', 'math_loop_with_switch_in_body',
    (create, { Test, _ }) => create(() => {
      // A switch inside the loop body: the case matches when the
      // accumulator is 0, so every iteration takes the default and
      // adds 100 — the input of 10 becomes 410.
      const dp = DataVariable(undefined, 'math_loop_switch_body_input')
      dp.set(NBT.float(10))

      const out = _.Math(Float, (math, v: Float) => {
        const acc = math.float(v)
        math.for([0, 3], 'iterate', (i) => {
          math.switch(acc, [
            ['case', 0, () => { acc.add(i) }],
            ['default', () => { acc.add(100) }],
          ])
        })
        math.return(acc)
      })(dp).data()

      _.if(out.equals(NBT.float(410)), () => Test.succeed())
      .else(() => Test.fail(out))
    }),
    async (r) => {
      expect(r.passed).toBe(true)
    })
}
