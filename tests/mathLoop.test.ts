import { describe, expect, test } from 'bun:test'
import { Float, Integer } from '../dist/exports/index.js'
import { compile } from './utils/index.js'

/**
 * Math block loops.
 *
 * A loop's body is unrolled — it runs once per iteration — so the
 * compiler has to know how many iterations there are before it emits
 * anything. That means the loop's iterator and its condition have to
 * be statically analysable, and a loop they don't describe is a
 * compile error rather than a silently wrong result.
 */

const providerJson = (out: Map<string, string>, family: string): string => {
  const entry = [...out.entries()].find(([path]) => path.includes(`${family}/`))
  return entry?.[1] ?? ''
}

/** A float math block whose body is `body`, compiled to its provider. */
const floatProvider = (name: string, body: (math: any, x: Float) => void): string => {
  const out = compile(name, (pack) => {
    pack.MCFunction('f', () => {
      pack._.Math(Float, (math, x: Float) => { body(math, x) }).toProvider(
        pack.DataVariable(undefined, 'dp_in'),
      )
    })
  })
  return providerJson(out, 'context_float_provider')
}

describe('Math loop unrolling', () => {
  test('a bounded loop is unrolled into its body', () => {
    // The range form counts 0, 1, 2, 3 — four iterations.
    const json = floatProvider('loop_range', (math, x) => {
      const acc = math.float(x)
      math.for([0, 3], 'iterate', (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })

    // The four additions collapse into one constant beside the
    // accumulator: 0 + 1 + 2 + 3 = 6.
    expect(json).toContain('"type": "add"')
    expect(json).toContain('6')
    expect(json).not.toContain('LoopIterator')
  })

  test('the explicit form counts the same way', () => {
    // `i < 10` — ten iterations, 0 through 9.
    const json = floatProvider('loop_explicit', (math, x) => {
      const acc = math.float(x)
      math.for(0, (i: Float) => i['<'](10), (i: Float) => i['+='](1), (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })

    expect(json).toContain('"type": "add"')
    expect(json).toContain('45')
  })

  test('the step decides how far the iterator travels', () => {
    // A step of 2 over `i < 10` — 0, 2, 4, 6, 8.
    const json = floatProvider('loop_step', (math, x) => {
      const acc = math.float(x)
      math.for(0, (i: Float) => i['<'](10), (i: Float) => i['+='](2), (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })

    expect(json).toContain('20')
  })

  test('the loop\'s result feeds the rest of the block', () => {
    // An operation after the loop chains onto the unrolled chain —
    // the doubling happens on the accumulator's value, so the
    // provider multiplies the unrolled sum.
    const json = floatProvider('loop_after', (math, x) => {
      const acc = math.float(x)
      math.for([0, 3], 'iterate', (i: Float) => {
        acc.add(i)
      })
      math.return(acc.multiply(2))
    })

    expect(json).toContain('"type": "mul"')
    expect(json).toContain('"type": "add"')
    expect(json).toContain('6')
  })

  test('an integer loop unrolls the same way', () => {
    const out = compile('loop_int', (pack) => {
      pack.MCFunction('f', () => {
        pack._.Math(Integer, (math, x: Integer) => {
          const acc = math.integer(x)
          math.for([0, 3], 'iterate', (i: Integer) => {
            acc.add(i)
          })
          math.return(acc)
        }).toProvider(pack.DataVariable(undefined, 'dp_in').integer())
      })
    })

    expect(providerJson(out, 'context_int_provider')).toContain('6')
  })
})

describe('Math loop bounds', () => {
  test('a dynamic bound is fine when a static one bounds it too', () => {
    // The dynamic conjunct can end the loop earlier; the static one
    // is what caps it, so the count is still known.
    const json = floatProvider('loop_dynamic_and', (math, x) => {
      const acc = math.float(x)
      const limit = math.float(x)
      math.for(0, (i: Float) => math.and(i['<'](limit), i['<'](10)), (i: Float) => i['+='](1), (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })

    expect(json).toContain('45')
  })

  test('a dynamic bound on its own has no static bound', () => {
    expect(() => floatProvider('loop_dynamic', (math, x) => {
      const acc = math.float(x)
      const limit = math.float(x)
      math.for(0, (i: Float) => i['<'](limit), (i: Float) => i['+='](1), (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })).toThrow(/no static bound/)
  })

  test('a loop with more than 100 iterations is refused', () => {
    expect(() => floatProvider('loop_too_long', (math, x) => {
      const acc = math.float(x)
      math.for([0, 100], 'iterate', (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })).toThrow(/more than the 100 allowed/)
  })

  test('exactly 100 iterations is allowed', () => {
    const json = floatProvider('loop_hundred', (math, x) => {
      const acc = math.float(x)
      math.for([0, 99], 'iterate', (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })

    // 0 + 1 + … + 99 = 4950.
    expect(json).toContain('4950')
  })

  test('a step that is not a constant is refused', () => {
    expect(() => floatProvider('loop_bad_step', (math, x) => {
      const acc = math.float(x)
      math.for(0, (i: Float) => i['<'](10), (i: Float) => i['*='](2), (i: Float) => {
        acc.add(i)
      })
      math.return(acc)
    })).toThrow(/step isn't a constant/)
  })

  test('a while loop has no iterator to bound', () => {
    expect(() => floatProvider('loop_while', (math, x) => {
      const acc = math.float(x)
      math.while(math.float(x)['<'](10), () => {
        acc.add(1)
      })
      math.return(acc)
    })).toThrow(/while loop has no iterator/)
  })

  test('a return inside a loop is refused', () => {
    expect(() => floatProvider('loop_return', (math, x) => {
      const acc = math.float(x)
      math.for([0, 3], 'iterate', (i: Float) => {
        math.return(acc)
      })
      math.return(acc)
    })).toThrow(/return inside a loop/)
  })
})

describe('Math loop branches', () => {
  test('a branch inside the body becomes a conditional update', () => {
    // The accumulator only advances on the iterations whose condition
    // holds — the branch compiles to MC's `conditional` provider.
    const json = floatProvider('loop_branch_body', (math, x) => {
      const acc = math.float(x)
      math.for([0, 3], 'iterate', (i: Float) => {
        math.if(i['<'](2), () => { acc.add(i) })
      })
      math.return(acc)
    })

    expect(json).toContain('"type": "conditional"')
    expect(json).not.toContain('LoopIterator')
  })

  test('a branch inside the body keeps the whole chain', () => {
    // The mutation after the branch continues the chain the branch
    // was on — the branch does not start a chain of its own.
    const json = floatProvider('loop_branch_chain', (math, x) => {
      const acc = math.float(x)
      math.for([0, 3], 'iterate', (i: Float) => {
        math.if(i['<'](2), () => { acc.add(i) })
        acc.add(10)
      })
      math.return(acc)
    })

    expect(json).toContain('"type": "conditional"')
    expect(json).toContain('"type": "add"')
  })
})

describe('Math constant folding in aggregates', () => {
  test('the constant inputs of an aggregate collapse into one', () => {
    const json = floatProvider('fold_aggregate', (math, x) => {
      const acc = math.float(x)
      math.return(acc.add(1).add(2).add(3))
    })

    expect(json).toContain('6')
    expect(json).not.toContain('"1"')
  })

  test('the smallest of the constants wins', () => {
    const json = floatProvider('fold_min', (math, x) => {
      math.return(math.min(math.float(x), 5, 3))
    })

    expect(json).toContain('"type": "min"')
    expect(json).toContain('3')
  })

  test('the largest of the constants wins', () => {
    const json = floatProvider('fold_max', (math, x) => {
      math.return(math.max(math.float(x), 5, 3))
    })

    expect(json).toContain('"type": "max"')
    expect(json).toContain('5')
  })
})
