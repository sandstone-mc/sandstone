import { describe, expect, test } from 'bun:test'
import {
  _,
  DataVariable,
  execute,
  give,
  Label,
  Macro as $,
  MCFunction,
  Objective,
  returnCmd,
  say,
  tellraw,
  Variable,
  UUID,
  Data,
} from '../dist/exports/index.js'
import { compile, mcfunctionBody, snapshotAll, withDebugLogs } from './utils/index.js'


describe('Flow snapshots', () => {
  describe('_.if / _.elseIf / _.else', () => {
    test('single execute.if with single-command body', () => {
      const out = compile('if_single', () => {
        say('before execute.if.run.say')
        execute.if.entity('@s').run.say('inside')
        say('after execute.if.run.say')
      })
      snapshotAll(out)
    })

    test('single execute.if with multi-command body', () => {
      const out = compile('if_multi', () => {
        say('before execute.if')
        execute.if.entity('@s').run(() => {
          say('a')
          say('b')
        })
        say('after execute.if')
      })
      snapshotAll(out)
    })

    test('Flow _.if with entity condition', () => {
      const out = compile('flow_if_entity', () => {
        say('before _.if')
        _.if(_.entity('@a'), () => {
          say('entity exists')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('Flow _.if with score range condition', () => {
      const out = compile('flow_if_score', () => {
        say('before _.if')
        const counter = Objective.create('counter')
        _.if(counter('@s').greaterThan(5), () => {
          say('big')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('Flow _.if / _.elseIf / _.else', () => {
      const out = compile('flow_if_elseif_else', () => {
        say('before if/elseif/else')
        const score = Objective.create('mode')
        _.if(score('@s').equalTo(0), () => {
          say('zero')
        }).elseIf(score('@s').equalTo(1), () => {
          say('one')
        }).else(() => {
          say('other')
        })
        say('after if/elseif/else')
      })
      snapshotAll(out)
    })

    test('nested Flow _.if', () => {
      const out = compile('flow_nested_if', () => {
        say('before outer _.if')
        _.if(_.entity('@a'), () => {
          say('before inner _.if')
          _.if(_.entity('@s'), () => {
            say('inside inner _.if')
          })
          say('after inner _.if')
        })
        say('after outer _.if')
      })
      snapshotAll(out)
    })

    test('Flow _.if body in middle of function (not tail)', () => {
      const out = compile('flow_if_mid', () => {
        say('before if')
        _.if(_.entity('@s'), () => {
          say('inside if')
        })
        say('after if')
      })
      snapshotAll(out)
    })

    test('Flow empty body: _.if(cond, () => {}) throws', () => {
      expect(() =>
        compile('flow_if_empty', () => {
          _.if(_.entity('@s'), () => {
            // intentionally empty
          })
        }),
      ).toThrow(/Flow clause body is empty/)
    })

    test('Flow empty body: _.if(cond) (no callback, no .run/.return) throws', () => {
      // `_.if(cond)` without a follow-up `.run.<cmd>` / `.return(...)` leaves
      // the IfNode body empty — the visitor detects this and throws.
      expect(() =>
        compile('flow_if_no_followup', () => {
          _.if(_.entity('@s[tag=ready]'))
        }),
      ).toThrow(/Flow clause body is empty/)
    })

    test('Flow _.if with .run.<command> body', () => {
      const out = compile('flow_if_run_only', () => {
        say('before if')
        _.if(Label('test')('@s')).run.say('inside via run')
        say('after if')
      })
      snapshotAll(out)
    })

    test('Flow _.if(cb).elseIf(...).run.<command> chain (chain ends at elseIf.run)', () => {
      const out = compile('flow_if_elseIf_run', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0]), () => {
          say('zero via cb')
        })
          .elseIf(counter('@s').matches([1, 1])).run
          .say('one via run')
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow _.if(cb).elseIf(cb).else.run.<command> chain (chain ends at else.run)', () => {
      const out = compile('flow_if_else_else_run', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0]), () => {
          say('zero via cb')
        })
          .elseIf(counter('@s').matches([1, 1]), () => {
            say('one via cb')
          })
          .else
          .run.say('fallback via run')
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return() bare return, no chain', () => {
      const out = compile('flow_if_return_bare', () => {
        say('before if-return')
        _.if(Label('test')('@s')).return()
        say('after if-return (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return(15) return with value', () => {
      const out = compile('flow_if_return_value', () => {
        say('before if-return')
        _.if(Label('test')('@s')).return(15)
        say('after if-return (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return(15).else(cb) value-return + else chain', () => {
      const out = compile('flow_if_return_value_else', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0])).return(15).else(() => {
          say('else body')
        })
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return().else(cb) bare return + else chain', () => {
      const out = compile('flow_if_return_else', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0])).return().else(() => {
          say('else body')
        })
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return.run.<command> return-run chain (chain ends at .run)', () => {
      const out = compile('flow_if_return_run', () => {
        say('before if-return-run')
        _.if(Label('test')('@s')).return.run.say('via return run')
        say('after if-return-run (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return.run(callback) return-run with a callback body', () => {
      const out = compile('flow_if_return_run_callback', () => {
        say('before if-return-run')
        _.if(Label('test')('@s')).return.run(() => {
          say('first')
          say('second')
        })
        say('after if-return-run (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return.run(callback) with a single command in the callback', () => {
      const out = compile('flow_if_return_run_callback_single', () => {
        say('before if-return-run')
        _.if(Label('test')('@s')).return.run(() => {
          say('only one')
        })
        say('after if-return-run (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A, cb).else.return.run(callback) return-run with a callback body in else', () => {
      const out = compile('flow_if_else_return_run_callback', () => {
        say('before chain')
        _.if(Label('test')('@s'), () => {
          say('then body')
        }).else.return.run(() => {
          say('first')
          say('second')
        })
        say('after chain (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A, cb).elseIf(B).return.run(callback) return-run with a callback body in elseIf', () => {
      const out = compile('flow_if_elseif_return_run_callback', () => {
        say('before chain')
        _.if(Label('test')('@s'), () => {
          say('then body')
        }).elseIf(Label('test2')('@s')).return.run(() => {
          say('first')
          say('second')
        })
        say('after chain (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A).return.fail()', () => {
      const out = compile('flow_if_return_fail', () => {
        say('before if-return-fail')
        _.if(Label('test')('@s')).return.fail()
        say('after if-return-fail (should not appear at runtime)')
      })
      snapshotAll(out)
    })

    test('Flow _.if(A, cb).else(cb2) bodies do not return', () => {
      const out = compile('flow_if_else_return', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0]), () => {
          say('if body')
        }).else(() => {
          say('else body')
        })
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow anti-pattern: _.if(cond, cb => _.return()) throws', () => {
      expect(() =>
        compile('flow_anti_pattern_if_cb_return', () => {
          _.if(_.entity('@s[tag=ready]'), () => _.return())
        }),
      ).toThrow(/Flow anti-pattern detected/)
    })

    test('Flow anti-pattern: _.if(cond, cb1).else(cb2 => _.return()) throws', () => {
      expect(() =>
        compile('flow_anti_pattern_else_cb_return', () => {
          _.if(_.entity('@s[tag=ready]'), () => {
            say('if body')
          }).else(() => _.return())
        }),
      ).toThrow(/Flow anti-pattern detected/)
    })

    test('Flow anti-pattern: _.if(cond, cb => returnCmd(15)) throws', () => {
      expect(() =>
        compile('flow_anti_pattern_if_cb_return_cmd', () => {
          _.if(_.entity('@s[tag=ready]'), () => {
            returnCmd(15)
          })
        }),
      ).toThrow(/Flow anti-pattern detected/)
    })

    test('Flow anti-pattern: _.if(cond, cb => returnCmd.fail()) throws', () => {
      expect(() =>
        compile('flow_anti_pattern_if_cb_fail', () => {
          _.if(_.entity('@s[tag=ready]'), () => {
            returnCmd.fail()
          })
        }),
      ).toThrow(/Flow anti-pattern detected/)
    })

    test('Flow anti-pattern does NOT fire for _.if(cond).run.returnCmd()', () => {
      // No callback — uses `.run.<cmd>` proxy. Should compile fine.
      const out = compile('flow_no_anti_pattern_run', () => {
        _.if(_.entity('@s[tag=ready]')).run.returnCmd()
      })
      snapshotAll(out)
    })

    test('Flow anti-pattern does NOT fire for _.if(cond).return() (no callback)', () => {
      const out = compile('flow_no_anti_pattern_return_getter', () => {
        _.if(_.entity('@s[tag=ready]')).return()
      })
      snapshotAll(out)
    })

    test('Flow empty body: _.if(cond, cb1).else(() => {}) throws (chain else)', () => {
      expect(() =>
        compile('flow_empty_else_body', () => {
          _.if(_.entity('@s[tag=ready]'), () => {
            say('if body')
          }).else(() => {})
        }),
      ).toThrow(/Flow clause body is empty/)
    })

    test('Flow empty body: _.if(cond, cb1).elseIf(cond2, () => {}) throws (chain elseIf)', () => {
      expect(() =>
        compile('flow_empty_elseif_body', () => {
          _.if(_.entity('@s[tag=ready]'), () => {
            say('if body')
          }).elseIf(_.entity('@s[tag=waiting]'), () => {})
        }),
      ).toThrow(/Flow clause body is empty/)
    })

    test('Flow _.if(cond, cb).else.return() bare return inside else', () => {
      const out = compile('flow_if_else_return_bare', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0]), () => {
          say('if body')
        })
          .else
          .return()
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow _.if(cond, cb).else.return(15) value return inside else', () => {
      const out = compile('flow_if_else_return_value', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0]), () => {
          say('if body')
        })
          .else
          .return(15)
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow _.if(cond, cb).else.return.run.<cmd> return-run inside else', () => {
      const out = compile('flow_if_else_return_run', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0]), () => {
          say('if body')
        })
          .else
          .return
          .run
          .say('else via return run')
        say('after chain')
      })
      snapshotAll(out)
    })

    test('Flow _.if(cond, cb).elseIf(cond2).return.run.<cmd> return-run inside elseIf', () => {
      const out = compile('flow_if_elseif_return_run', () => {
        const counter = Objective.create('counter')
        say('before chain')
        _.if(counter('@s').matches([0, 0]), () => {
          say('if body')
        })
          .elseIf(counter('@s').matches([1, 1]))
          .return.run
          .say('elseIf via return run')
        say('after chain')
      })
      snapshotAll(out)
    })
  })

  describe('_.while / _.doWhile', () => {
    test('while loop with score range condition', () => {
      const out = compile('flow_while', () => {
        say('before _.while')
        const i = Objective.create('i')
        _.while(i('@s').matches([0, 5]), () => {
          say('looping')
          i('@s').add(1)
        })
        say('after _.while')
      })
      snapshotAll(out)
    })

    test('doWhile loop', () => {
      const out = compile('flow_dowhile', () => {
        say('before _.doWhile')
        const i = Objective.create('i')
        _.doWhile(i('@s').matches([0, 3]), () => {
          say('once at least')
          i('@s').add(1)
        })
        say('after _.doWhile')
      })
      snapshotAll(out)
    })

    test('nested while loop', () => {
      const out = compile('flow_while_nested', () => {
        say('before outer _.while')
        const i = Objective.create('i')
        const j = Objective.create('j')
        _.while(i('@s').matches([0, 2]), () => {
          say('before inner _.while')
          _.while(j('@s').matches([0, 2]), () => {
            say('inner')
            j('@s').add(1)
          })
          say('after inner _.while')
          j('@s').set(0)
          i('@s').add(1)
        })
        say('after outer _.while')
      })
      snapshotAll(out)
    })

    test('while loop with break via _.throw', () => {
      const out = compile('flow_while_break', () => {
        say('before _.while')
        const i = Objective.create('i')
        _.while(i('@s').matches([0, 10]), () => {
          say('before inner _.if')
          _.if(i('@s').equalTo(3), () => {
            _.throw('exiting')
          })
          say('after inner _.if')
          i('@s').add(1)
        })
        say('after _.while')
      })
      snapshotAll(out)
    })
  })

  describe('_.for', () => {
    test('for range (i from 0 to 5)', () => {
      const out = compile('flow_for_range', () => {
        say('before _.for')
        _.for([0, 5], 'iterate', (i) => {
          say(`step ${i}`)
        })
        say('after _.for')
      })
      snapshotAll(out)
    })

    test('for (init; cond; step) form', () => {
      const out = compile('flow_for_i', () => {
        say('before _.for')
        _.for(0, (i) => i.lessThan(3), (i) => i.add(1), (i) => {
          say(`num ${i}`)
        })
        say('after _.for')
      })
      snapshotAll(out)
    })

    test('for-of over a Data array', () => {
      const out = compile('flow_for_of', (pack) => {
        say('before _.for')
        const list = pack.DataArray([1, 2, 3])
        _.for('entry', 'of', list, (entry) => {
          tellraw('@a', ['got', entry])
        })
        say('after _.for')
      })
      snapshotAll(out)
    })

    test('for-of with [i, entry]', () => {
      const out = compile('flow_for_of_indexed', (pack) => {
        say('before _.for')
        const list = pack.DataArray(['a', 'b'])
        _.for(['i', 'entry'], 'of', list, (i, entry) => {
          tellraw('@a', ['i', i, 'entry', entry])
        })
        say('after _.for')
      })
      snapshotAll(out)
    })

    test('nested for loops', () => {
      const out = compile('flow_for_nested', () => {
        say('before outer _.for')
        _.for([0, 2], 'iterate', (i) => {
          say('before inner _.for')
          _.for([0, 2], 'iterate', (j) => {
            say(`${i},${j}`)
          })
          say('after inner _.for')
        })
        say('after outer _.for')
      })
      snapshotAll(out)
    })
  })

  describe('_.switch', () => {
    test('switch on score with static cases', () => {
      const out = compile('flow_switch_score', () => {
        say('before switch')
        const mode = Objective.create('mode')
        _.switch(mode('@s'), [
          ['case', 0, () => say('zero')],
          ['case', 1, () => say('one')],
          ['case', 2, () => say('two')],
        ])
        say('after switch')
      })
      snapshotAll(out)
    })

    test('switch on score with default', () => {
      const out = compile('flow_switch_score_default', () => {
        say('before switch')
        const mode = Objective.create('mode')
        _.switch(mode('@s'), [
          ['case', 0, () => say('zero')],
          ['case', 1, () => say('one')],
          ['default', () => say('fallback')],
        ])
        say('after switch')
      })
      snapshotAll(out)
    })

    test('switch on NBT data', () => {
      const out = compile('flow_switch_nbt', () => {
        say('before switch')
        const item = DataVariable({ id: 'a' }, 'item')
        _.switch(item, [
          ['case', { id: 'a' }, () => say('matched a')],
          ['case', { id: 'b' }, () => say('matched b')],
        ])
        say('after switch')
      })
      snapshotAll(out)
    })

    test('switch with condition cases', () => {
      const out = compile('flow_switch_conditions', () => {
        say('before switch')
        const score = Objective.create('s')
        _.switch(score('@s'), [
          ['case', (s: any) => s.greaterThan(10), () => say('big')],
          ['case', (s: any) => s.equalTo(0), () => say('zero')],
          ['default', () => say('other')],
        ])
        say('after switch')
      })
      snapshotAll(out)
    })

    test('switch as last node in function', () => {
      const out = compile('flow_switch_tail', () => {
        say('before switch')
        const mode = Objective.create('mode')
        _.switch(mode('@s'), [
          ['case', 0, () => say('zero')],
          ['default', () => say('other')],
        ])
        say('after switch')
      })
      snapshotAll(out)
    })
  })

  describe('_.and / _.or', () => {
    test('_.if with _.and of two entity conditions', () => {
      const out = compile('if_with_and_entities', () => {
        say('before _.if')
        _.if(_.and(_.entity('@a'), _.entity('@s')), () => {
          say('inside _.if with _.and')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.or of two entity conditions', () => {
      const out = compile('if_with_or_entities', () => {
        say('before _.if')
        _.if(_.or(_.entity('@a'), _.entity('@s')), () => {
          say('inside _.if with _.or')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.and of two score conditions', () => {
      const out = compile('if_with_and_scores', () => {
        say('before _.if')
        const a = Objective.create('a')
        const b = Objective.create('b')
        _.if(_.and(a('@s').greaterThan(0), b('@s').lessThan(10)), () => {
          say('inside _.if with score _.and')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.or of two score conditions', () => {
      const out = compile('if_with_or_scores', () => {
        say('before _.if')
        const a = Objective.create('a')
        const b = Objective.create('b')
        _.if(_.or(a('@s').equalTo(0), b('@s').equalTo(1)), () => {
          say('inside _.if with score _.or')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with DataPointExists condition', () => {
      const out = compile('if_data_exists', () => {
        const storage = DataVariable({ foo: 1 }, 'storage')
        say('before _.if')
        _.if(storage, () => {
          say('storage exists')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.and including a DataPointExists', () => {
      const out = compile('if_and_data_exists', () => {
        const storage = DataVariable({ foo: 1 }, 'storage')
        say('before _.if')
        _.if(_.and(_.entity('@s'), storage), () => {
          say('storage and entity exist')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.or including a DataPointExists', () => {
      const out = compile('if_or_data_exists', () => {
        const storage = DataVariable({ foo: 1 }, 'storage')
        say('before _.if')
        _.if(_.or(_.entity('@s'), storage), () => {
          say('storage or entity exists')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.and mixing score + DataPoint + entity', () => {
      const out = compile('if_and_mixed', () => {
        say('before _.if')
        const counter = Objective.create('counter')
        const storage = DataVariable({ foo: 1 }, 'storage')
        _.if(_.and(_.entity('@s'), counter('@s').greaterThan(0), storage), () => {
          say('all three true')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.or mixing score + DataPoint + entity', () => {
      const out = compile('if_or_mixed', () => {
        say('before _.if')
        const counter = Objective.create('counter')
        const storage = DataVariable({ foo: 1 }, 'storage')
        _.if(_.or(_.entity('@s'), counter('@s').equalTo(0), storage), () => {
          say('any of three')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.and via Array form', () => {
      const out = compile('if_and_array_form', () => {
        say('before _.if')
        const a = Objective.create('a')
        const b = Objective.create('b')
        _.if(_.and([a('@s').greaterThan(0), b('@s').lessThan(10)]), () => {
          say('and from array')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.if with _.or via Array form', () => {
      const out = compile('if_or_array_form', () => {
        say('before _.if')
        const a = Objective.create('a')
        const b = Objective.create('b')
        _.if(_.or([a('@s').equalTo(0), b('@s').equalTo(1)]), () => {
          say('or from array')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.await.until with _.and condition (in asyncContext)', () => {
      const out = compile('await_until_and', () => {
        say('before MCFunction(async_until_and_fn)')
        const ready = Objective.create('ready')
        const flag = DataVariable({ ok: true }, 'flag')
        MCFunction('async_until_and_fn', () => {
          _.await.until(_.and(ready('@s').equalTo(1), flag), '1s')
          say('after _.await.until (and)')
        }, { asyncContext: true })
        say('after MCFunction(async_until_and_fn)')
      })
      snapshotAll(out)
    })

    test('_.await.until with _.or condition (in asyncContext)', () => {
      const out = compile('await_until_or', () => {
        say('before MCFunction(async_until_or_fn)')
        const ready = Objective.create('ready')
        const flag = DataVariable({ ok: true }, 'flag')
        MCFunction('async_until_or_fn', () => {
          _.await.until(_.or(ready('@s').equalTo(1), flag), '1s')
          say('after _.await.until (or)')
        }, { asyncContext: true })
        say('after MCFunction(async_until_or_fn)')
      })
      snapshotAll(out)
    })

    test('_.await.until with DataPointExists condition (in asyncContext)', () => {
      const out = compile('await_until_data', () => {
        say('before MCFunction(async_until_data_fn)')
        const ready = DataVariable({ go: true }, 'ready')
        MCFunction('async_until_data_fn', () => {
          _.await.until(ready, '1s')
          say('after _.await.until (data exists)')
        }, { asyncContext: true })
        say('after MCFunction(async_until_data_fn)')
      })
      snapshotAll(out)
    })

    test('_.and with variadic (Array) form', () => {
      const out = compile('and_variadic_array', () => {
        const a = Objective.create('a')
        const b = Objective.create('b')
        _.and([a('@s').greaterThan(0), b('@s').lessThan(10)])
      })
      snapshotAll(out)
    })

    test('_.or with variadic (Array) form', () => {
      const out = compile('or_variadic_array', () => {
        const a = Objective.create('a')
        const b = Objective.create('b')
        _.or([a('@s').equalTo(0), b('@s').equalTo(1)])
      })
      snapshotAll(out)
    })

    // ---- negated-AND restructure ----
    // MC has no OR, so `!(A && B)` (= `!A || !B`) can't be expressed as a flat
    // execute chain. The visitor restructures `_.not(_.and(...))` to keep the
    // semantics reachable, with three layouts depending on context:
    //   - tail of host, no else chain → inline `execute if A if B run return 0` + then
    //   - mid-host, no else chain     → child mcfunction with the same inline layout
    //   - has elseIf/else chain       → flag-score + `return run <then>` so the chain stays reachable
    //   - has plain else (no elseIf)  → swap roles and let the existing ifElse visitor process the inverted form

    test('_.not(_.and(...)) — tail of host (inline)', () => {
      const out = compile('not_and_tail', () => {
        say('before _.if')
        _.if(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('inside negated AND')
        })
      })
      snapshotAll(out)
    })

    test('_.not(_.and(...)) — mid-function (inlined flag-score, no child mcfunction)', () => {
      const out = compile('not_and_mid', () => {
        say('before _.if')
        say('also before _.if')
        _.if(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('inside negated AND')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.not(_.and(...)) + elseIf (flag-score restructure, chain stays reachable)', () => {
      const out = compile('not_and_with_elseif', () => {
        say('before _.if')
        const counter = Objective.create('counter')
        _.if(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('then branch')
        }).elseIf(counter('@s').equalTo(1), () => {
          say('elseIf branch')
        }).else(() => {
          say('else branch')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.not(_.and(...)) + else (swap roles, existing visitor processes inverted form)', () => {
      const out = compile('not_and_with_else', () => {
        say('before _.if')
        _.if(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('then branch')
        }).else(() => {
          say('else branch')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.not(_.and(single)) — single-child AND does NOT trigger restructure', () => {
      const out = compile('not_and_single', () => {
        say('before _.if')
        _.if(_.not(_.and(_.entity('@a[tag=foo]'))), () => {
          say('inside (single-child AND, no restructure)')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('_.not(_.and(...)) with three children (covers arbitrary-length AND)', () => {
      const out = compile('not_and_three', () => {
        _.if(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'), _.entity('@a[tag=qux]'))), () => {
          say('inside negated AND of three')
        })
      })
      snapshotAll(out)
    })

    test('_.not(_.and(...)) with score-based AND children', () => {
      const out = compile('not_and_scores', () => {
        const a = Objective.create('a')
        const b = Objective.create('b')
        _.if(_.not(_.and(a('@s').greaterThan(0), b('@s').lessThan(10))), () => {
          say('inside score-based negated AND')
        })
      })
      snapshotAll(out)
    })

    test('_.if(C) + elseIf(_.not(_.and(A, B))) + else — negate-AND in elseIf position (swap)', () => {
      const out = compile('not_and_in_elseif', () => {
        _.if(_.entity('@s'), () => {
          say('if branch')
        }).elseIf(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('elseIf branch (negate-AND)')
        }).else(() => {
          say('else branch')
        })
      })
      snapshotAll(out)
    })

    test('_.if(_.not(_.and(A,B))) + elseIf(_.not(_.and(C,D))) + else — root flag-score + last elseIf swap', () => {
      const out = compile('not_and_in_both', () => {
        _.if(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('then branch')
        }).elseIf(_.not(_.and(_.entity('@a[tag=bar]'), _.entity('@a[tag=qux]'))), () => {
          say('elseIf branch (negate-AND)')
        }).else(() => {
          say('else branch')
        })
      })
      snapshotAll(out)
    })

    test('_.if + 2x elseIf + else, all negate-AND — two flag-scores + last elseIf swap', () => {
      const out = compile('not_and_three_chain', () => {
        _.if(_.not(_.and(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('then branch')
        }).elseIf(_.not(_.and(_.entity('@a[tag=bar]'), _.entity('@a[tag=qux]'))), () => {
          say('first elseIf branch')
        }).elseIf(_.not(_.and(_.entity('@a[tag=cat]'), _.entity('@a[tag=hat]'))), () => {
          say('second elseIf branch')
        }).else(() => {
          say('else branch')
        })
      })
      snapshotAll(out)
    })
  })

  describe('_.not(_.or(...)) De Morgan restructure', () => {
    // `_.not(_.or(A, B, ...))` is restructured via De Morgan's into
    // `_.and(_.not(A), _.not(B), ...)`. MC's `execute unless A unless B ...`
    // chain natively produces `!A && !B` = `!(A || B)` — no or_check child
    // mcfunction needed.

    test('_.if(_.or(A, B), then) — baseline (uses or_check child mcfunction)', () => {
      const out = compile('or_basic', () => {
        _.if(_.or(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]')), () => {
          say('inside OR')
        })
      })
      snapshotAll(out)
    })

    test('_.if(_.not(_.or(A, B)), then) — De Morgan restructure (no or_check)', () => {
      const out = compile('not_or_basic', () => {
        _.if(_.not(_.or(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('inside negated OR')
        })
      })
      snapshotAll(out)
    })

    test('_.if(_.not(_.or(A, B)), then).else(elseBody)', () => {
      const out = compile('not_or_with_else', () => {
        _.if(_.not(_.or(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('then branch')
        }).else(() => {
          say('else branch')
        })
      })
      snapshotAll(out)
    })

    test('_.if(C) + elseIf(_.not(_.or(A, B))) + else — negate-OR in elseIf position', () => {
      const out = compile('not_or_in_elseif', () => {
        _.if(_.entity('@s'), () => {
          say('if branch')
        }).elseIf(_.not(_.or(_.entity('@a[tag=foo]'), _.entity('@a[tag=baz]'))), () => {
          say('elseIf branch (negate-OR)')
        }).else(() => {
          say('else branch')
        })
      })
      snapshotAll(out)
    })
  })

  describe('_.throw', () => {
    test('throw with string error in _.if', () => {
      const out = compile('throw_basic', () => {
        say('before _.if')
        _.if(_.entity('@s'), () => {
          _.throw('something broke')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('throw with broadcast=false', () => {
      const out = compile('throw_no_broadcast', () => {
        say('before _.if')
        _.if(_.entity('@s'), () => {
          _.throw('quiet error', false)
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('throw with JSON component', () => {
      const out = compile('throw_component', () => {
        say('before _.if')
        _.if(_.entity('@s'), () => {
          _.throw({ text: 'oops', color: 'red' })
        })
        say('after _.if')
      })
      snapshotAll(out)
    })
  })

  describe('async flow', () => {
    test('sleep in asyncContext MCFunction', () => {
      const out = compile('async_sleep', () => {
        say('before MCFunction(async_sleep_fn)')
        MCFunction('async_sleep_fn', () => {
          say('before _.await.sleep')
          _.await.sleep('1s')
          say('after _.await.sleep')
        }, { asyncContext: true })
        say('after MCFunction(async_sleep_fn)')
      })
      snapshotAll(out)
    })

    test('sleep with logPath', () => {
      const out = compile('async_sleep_logpath', () => {
        say('before MCFunction(async_sleep_logpath_fn)')
        MCFunction('async_sleep_logpath_fn', () => {
          _.await.sleep('1s', true)
        }, { asyncContext: true })
        say('after MCFunction(async_sleep_logpath_fn)')
      })
      snapshotAll(out)
    })

    test('sleep inside execute.run', () => {
      const out = compile('async_sleep_in_execute', () => {
        say('before MCFunction(async_in_execute)')
        MCFunction('async_in_execute', () => {
          say('before execute.run')
          execute.as('@a').at('@s').run(() => {
            say('before _.await.sleep')
            _.await.sleep('1s')
            say('after _.await.sleep')
          })
          say('after execute.run')
        }, { asyncContext: true })
        say('after MCFunction(async_in_execute)')
      })
      snapshotAll(out)
    })

    test('sleep inside execute.run with asyncContext', () => {
      const out = compile('async_sleep_asynccontext', () => {
        say('before MCFunction(async_asynccontext)')
        MCFunction('async_asynccontext', () => {
          say('before execute.run')
          execute.as('@a').at('@s').run(() => {
            say('before _.await.sleep')
            _.await.sleep('1s')
            say('after _.await.sleep')
          })
          say('after execute.run')
        }, { asyncContext: true })
        say('after MCFunction(async_asynccontext)')
      })
      snapshotAll(out)
    })

    test('until with a score condition', () => {
      const out = compile('async_until', () => {
        say('before MCFunction(async_until_fn)')
        const ready = Objective.create('ready')
        MCFunction('async_until_fn', () => {
          _.await.until(ready('@s').equalTo(1), '1s')
          say('after _.await.until')
        }, { asyncContext: true })
        say('after MCFunction(async_until_fn)')
      })
      snapshotAll(out)
    })

    test('two sequential _.await.until in same asyncContext mcfunction', () => {
      // Regression: a second `_.await.until` placed inside the first's
      // continuation body (along with another command) created a
      // multi-body `return run` wrapper after cleanupUntil spliced the
      // continuation into it. Threw "Return run nodes can only have one
      // child node" at save time. The fix keeps the wrapper calling the
      // continuation (which now holds the multi-command body) when the
      // body can't be inlined into the wrapper's 1-child constraint.
      const out = compile('async_two_until', () => {
        say('before MCFunction(async_two_until_fn)')
        const cond1 = Objective.create('cond1')
        const cond2 = Objective.create('cond2')
        MCFunction('async_two_until_fn', () => {
          _.await.until(cond1('@s').equalTo(1), '1s')
          say('between')
          _.await.until(cond2('@s').equalTo(1), '1s')
          say('after both')
        }, { asyncContext: true })
        say('after MCFunction(async_two_until_fn)')
      })
      snapshotAll(out)
    })

    test('multiple sequential sleeps', () => {
      const out = compile('async_multi_sleep', () => {
        say('before MCFunction(async_multi)')
        MCFunction('async_multi', () => {
          say('before first _.await.sleep')
          _.await.sleep('1s')
          say('before second _.await.sleep')
          _.await.sleep('2s')
          say('after second _.await.sleep')
        }, { asyncContext: true })
        say('after MCFunction(async_multi)')
      })
      snapshotAll(out)
    })

    test('_.await.until nested in execute.run inside _.if (awaitIdx=-1 path)', () => {
      // Probes the `parent.body.indexOf(until) === -1` branch in
      // cleanupUntil. The await is inside `execute.as().run()` inside
      // `_.if()`; after helpers extract, the until sits nested inside
      // helpers rather than at `findAwaitParent`'s direct body. Without
      // a deeper search, `indexOf` returns -1 and the splice appends at
      // end — `until.body` ends up AFTER the surrounding `say(...)`,
      // reversing user order, and the inline `execute if predicate …
      // run …` in the appended poller re-checks the await condition.
      const out = compile('async_await_nested_in_execute_if', () => {
        MCFunction('async_await_nested_fn', () => {
          _.if(_.entity('@s'), () => {
            execute.as('@a').run(() => {
              _.await.until(_.entity('@s'), '1s')
              give('@s', 'diamond')
            })
            say('after')
          })
        }, { runOnLoad: true })
      })
      snapshotAll(out)
    })

    test('_.await.until schedule rewrite (non-asyncContext, runOnLoad)', () => {
      // Regression: without `asyncContext`, `sleep.ts` set the re-poll
      // schedule's target to the sleep mcfunction itself (rather than
      // `<sleep>/_context`). `cleanupUntil` deleted the sleep mcfunction
      // but left the schedule dangling at runtime — when the predicate
      // was false, the schedule fired and called a non-existent function,
      // breaking the re-poll loop. The fix rewrites the schedule to
      // call the poller directly.
      const out = compile('async_until_schedule_rewrite', () => {
        MCFunction('async_until_schedule_fn', () => {
          say('before first _.await.until')
          _.await.until(_.entity('@s'), '1t')
          say('between')
          _.await.sleep('5')
          say('between2')
          _.await.until(_.entity('@s'), '1t')
          say('after second _.await.until')
        }, { runOnLoad: true })
      })
      snapshotAll(out)
    })

    test('sleep inside a _.while', () => {
      const out = compile('async_sleep_in_while', () => {
        say('before MCFunction(async_in_while_fn)')
        const i = Objective.create('i')
        MCFunction('async_in_while_fn', () => {
          say('before _.while')
          _.while(i('@s').matches([0, 3]), () => {
            say('before _.await.sleep')
            _.await.sleep('1s')
            say('after _.await.sleep')
            i('@s').add(1)
          })
          say('after _.while')
        }, { asyncContext: true })
        say('after MCFunction(async_in_while_fn)')
      })
      snapshotAll(out)
    })

    test('sleep inside a _.if', () => {
      const out = compile('async_sleep_in_if', () => {
        say('before MCFunction(async_sleep_in_if_fn)')
        MCFunction('async_sleep_in_if_fn', () => {
          say('before _.if')
          _.if(_.entity('@s'), () => {
            say('before _.await.sleep')
            _.await.sleep('1s')
            say('after _.await.sleep')
          })
          say('after _.if')
        }, { asyncContext: true })
        say('after MCFunction(async_sleep_in_if_fn)')
      })
      snapshotAll(out)
    })
  })

  describe('combined / nested', () => {
    test('for loop with if inside', () => {
      const out = compile('nested_for_if', () => {
        say('before _.for')
        _.for([0, 3], 'iterate', (i) => {
          say('before _.if')
          _.if(_.entity('@s'), () => {
            say(`step ${i}`)
          })
          say('after _.if')
        })
        say('after _.for')
      })
      snapshotAll(out)
    })

    test('switch with non-return cases', () => {
      const out = compile('switch_no_return', () => {
        say('before _.switch')
        const mode = Objective.create('mode')
        _.switch(mode('@s'), [
          ['case', 0, () => say('case 0')],
          ['case', 1, () => say('case 1')],
        ])
        say('after _.switch')
      })
      snapshotAll(out)
    })

    test('Flow if/elseIf/else without return', () => {
      const out = compile('if_elseif_no_return', () => {
        const mode = Objective.create('mode')
        _.if(mode('@s').equalTo(0), () => {
          say('zero')
        }).elseIf(mode('@s').equalTo(1), () => {
          say('one')
        }).else(() => {
          say('other')
        })
      })
      snapshotAll(out)
    })

    test('execute.if with a callback body that uses Flow _.if', () => {
      const out = compile('execute_if_with_flow_if', () => {
        execute.if.entity('@a').run(() => {
          say('before inner if')
          _.if(_.entity('@s'), () => {
            say('inside inner if')
          })
          say('after inner if')
        })
      })
      snapshotAll(out)
    })

    test('throw inside a loop', () => {
      const out = compile('throw_in_loop', () => {
        _.for([0, 3], 'iterate', () => {
          _.throw('loop broke')
        })
      })
      snapshotAll(out)
    })

    test('multi-command execute body with mixed Flow + commands', () => {
      const out = compile('mixed_body', () => {
        say('before execute.if')
        execute.if.entity('@s').run(() => {
          say('first')
          say('before inner _.if')
          _.if(_.entity('@a'), () => {
            say('inside inner _.if')
          })
          say('after inner _.if')
          say('last')
        })
        say('after execute.if')
      })
      snapshotAll(out)
    })

    test('function call followed by Flow control', () => {
      const out = compile('call_then_flow', () => {
        say('before helper()')
        const helper = MCFunction('helper', () => say('helper'))
        helper()
        say('before _.if')
        _.if(_.entity('@s'), () => {
          say('after call')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('Flow _.if followed by function call', () => {
      const out = compile('flow_then_call', () => {
        say('before _.if')
        const helper = MCFunction('helper_b', () => say('helper b'))
        _.if(_.entity('@s'), () => {
          say('inside')
        })
        say('before helper()')
        helper()
        say('after helper()')
      })
      snapshotAll(out)
    })

    test('_.switch inside _.if', () => {
      const out = compile('switch_in_if', () => {
        say('before _.if')
        _.if(_.entity('@s'), () => {
          say('before _.switch')
          const mode = Objective.create('mode')
          _.switch(mode('@s'), [
            ['case', 0, () => say('zero')],
            ['default', () => say('other')],
          ])
          say('after _.switch')
        })
        say('after _.if')
      })
      snapshotAll(out)
    })

    test('execute.if.run.then chained (no return)', () => {
      const out = compile('execute_if_then', () => {
        say('before execute.if.run')
        execute.if.entity('@s').run(() => say('inside execute'))
        say('after execute.if.run')
      })
      snapshotAll(out)
    })
  })

  describe('misc commands touched by Flow visitors', () => {
    test('execute with chained subcommands and a Flow body', () => {
      const out = compile('execute_chained_flow', () => {
        say('before execute.as')
        execute.as('@a').at('@s').run(() => {
          say('before _.if')
          _.if(_.entity('@s'), () => {
            say('chained')
          })
          say('after _.if')
        })
        say('after execute.as')
      })
      snapshotAll(out)
    })

    test('macro-style variable with Flow control', () => {
      const out = compile('macro_with_flow', () => {
        say('before MCFunction(macro_flow)')
        const x = DataVariable(5)
        MCFunction('macro_flow', [x], () => {
          say('before _.if')
          _.if(_.entity('@s'), () => {
            $.give('@s', 'diamond', {}, x)
          })
          say('after _.if')
        })()
        say('after MCFunction(macro_flow)')
      })
      snapshotAll(out)
    })

    test('deeply nested if / while / for', () => {
      const out = compile('deep_nested', () => {
        say('before outer _.for')
        const i = Objective.create('i')
        _.for([0, 2], 'iterate', (n) => {
          say('before inner _.while')
          _.while(i('@s').matches([0, 1]), () => {
            say('before inner _.if')
            _.if(_.entity('@s'), () => {
              say(`step ${n}`)
            })
            say('after inner _.if')
            i('@s').add(1)
          })
          say('after inner _.while')
          i('@s').set(0)
        })
        say('after outer _.for')
      })
      snapshotAll(out)
    })

    test('_.with wraps Macro commands in a child macro mcfunction', () => {
      const out = compile('with_macro', () => {
        say('before _.with')
        const foo = DataVariable(20)
        _.with([foo], () => {
          $.give('@s', 'minecraft:diamond', {}, foo)
        })
        say('after _.with')
      })
      snapshotAll(out)
    })

    test('_.with with multiple env vars', () => {
      const out = compile('with_multi_env', () => {
        const foo = DataVariable(20)
        const bar = DataVariable('hello')
        _.with([foo, bar], () => {
          $.give('@s', 'minecraft:diamond', {}, foo)
          $.say(bar)
        })
      })
      snapshotAll(out)
    })

    test('_.with with two sequential calls share the parent mcfunction context', () => {
      const out = compile('with_sequential', () => {
        const foo = DataVariable(20)
        _.with([foo], () => {
          $.give('@s', 'minecraft:diamond', {}, foo)
        })
        say('between _.with calls')
        _.with([foo], () => {
          $.give('@s', 'minecraft:emerald', {}, foo)
        })
      })
      snapshotAll(out)
    })

    test('_.with hoists single execute prefix onto the function call', () => {
      const out = compile('with_hoist_execute', () => {
        const volume = DataVariable(20)
        _.with([volume], () => execute.as('@a').at('@s').run(() =>
          $.playsound('block.ancient_debris.break', 'block', '@s', '~ ~ ~', volume),
        ))
      })
      snapshotAll(out)
    })

    test('_.with hoists execute prefix after ContainerCommandsToMCFunctionVisitor extracts it', () => {
      // Optimization 2 path: an execute wrapping a `_.with` causes
      // ContainerCommandsToMCFunctionVisitor to extract the body into a
      // wrapper MCFunction (ResolveNBTNode + WithClass). The wrapper
      // becomes a one-line `execute as @a run function <wrapper>`, and
      // Optimization 2 must hoist `execute as @a` onto the macro call,
      // deleting the wrapper. The ResolveNBTNode's `set from` prep
      // travels with the new execute so the storage is still populated.
      const out = compile('with_extracted_execute_hoist', () => {
        const score = Variable(11)
        execute.as('@a').run(() => _.with([score], () => {
          $.say($`Hello ${score}!`)
        }))
      })
      snapshotAll(out)
    })

    test('_.with body without execute wrapper keeps nested $-prefixed commands', () => {
      const out = compile('with_no_hoist', () => {
        const foo = DataVariable(20)
        _.with([foo], () => {
          say('hi')
          $.give('@s', 'minecraft:diamond', {}, foo)
          $.give('@s', 'minecraft:emerald', {}, foo)
        })
      })
      snapshotAll(out)
    })
  })
})

describe('execute→function inlining (SimplifyExecuteFunctionVisitor)', () => {
  // Regression: SimplifyExecuteFunctionVisitor merged `execute A run function F1`
  // where F1 contained `execute B run function F2` (F2 = `say X`) into
  // `execute A B run function F2` — but then returned genericVisit, so F2 was
  // never inlined and a stray `<name>/execute_as/if.mcfunction` was emitted.
  // Fix: re-enter visitExecuteCommandNode so the merged body's new
  // FunctionCommandNode gets processed in turn.

  test('_.if nested inside execute.as() inlines fully — no helper function emitted', () => {
    const { result, logs } = withDebugLogs({
      envVar: 'SANDSTONE_DEBUG_SIMPLIFY_EXEC',
      prefix: '[SimplifyExec:',
      fn: () =>
        compile('inline_if_in_execute', () => {
          execute.as('@e').run(() => {
            _.if(_.entity('@s[type=item_display]'), () => {
              say('test complete')
            })
          })
        }),
    })

    expect(mcfunctionBody(result, 'inline_if_in_execute')).toBe(
      'execute as @e if entity @s[type=item_display] run say test complete\n',
    )

    // No helper functions should have been created.
    const helpers = [...result.keys()].filter((p) => p.includes('inline_if_in_execute/'))
    expect(helpers).toEqual([])

    expect(logs).toMatchSnapshot()
  })

  test('chained execute→function(F1)→execute→function(F2)→cmd inlines to one execute chain', () => {
    const { result, logs } = withDebugLogs({
      envVar: 'SANDSTONE_DEBUG_SIMPLIFY_EXEC',
      prefix: '[SimplifyExec:',
      fn: () =>
        compile('inline_chain', () => {
          execute.as('@a').run(() => {
            execute.if.entity('@s').run(() => {
              say('chained complete')
            })
          })
        }),
    })

    expect(mcfunctionBody(result, 'inline_chain')).toBe(
      'execute as @a if entity @s run say chained complete\n',
    )

    const helpers = [...result.keys()].filter((p) => p.includes('inline_chain/'))
    expect(helpers).toEqual([])

    expect(logs).toMatchSnapshot()
  })

  test('three+ nested executes all inline to a single execute chain', () => {
    const { result, logs } = withDebugLogs({
      envVar: 'SANDSTONE_DEBUG_SIMPLIFY_EXEC',
      prefix: '[SimplifyExec:',
      fn: () =>
        compile('inline_deep', () => {
          const counter = Objective.create('counter')
          execute.as('@a').run(() => {
            execute.if.entity('@s').run(() => {
              _.if(counter('@s').equalTo(0), () => {
                say('deep complete')
              })
            })
          })
        }),
    })

    expect(mcfunctionBody(result, 'inline_deep')).toBe(
      'execute as @a if entity @s if score @s test.counter matches 0 run say deep complete\n',
    )

    const helpers = [...result.keys()].filter((p) => p.includes('inline_deep/'))
    expect(helpers).toEqual([])

    expect(logs).toMatchSnapshot()
  })

  test('execute → _.if → execute → _.if → execute inlines to a single chain', () => {
    // Five nested levels alternating execute.run() and _.if() callbacks.
    // Each callback becomes an inner ExecuteCommandNode with isSingleExecute=false,
    // so ContainerCommandsToMCFunctionVisitor extracts each layer. The
    // recursive visitExecuteCommandNode fix must unwind every layer.
    const { result, logs } = withDebugLogs({
      envVar: 'SANDSTONE_DEBUG_SIMPLIFY_EXEC',
      prefix: '[SimplifyExec:',
      fn: () =>
        compile('inline_deeper', () => {
          const counter = Objective.create('counter')
          execute.as('@a').run(() => {
            _.if(counter('@s').equalTo(0), () => {
              execute.if.entity('@s').run(() => {
                _.if(counter('@s').matches([1, 5]), () => {
                  execute.if.entity('@p').run(() => {
                    say('very deep')
                  })
                })
              })
            })
          })
        }),
    })

    expect(mcfunctionBody(result, 'inline_deeper')).toBe(
      'execute as @a if score @s test.counter matches 0 if entity @s if score @s test.counter matches 1..5 if entity @p run say very deep\n',
    )

    const helpers = [...result.keys()].filter((p) => p.includes('inline_deeper/'))
    expect(helpers).toEqual([])

    expect(logs).toMatchSnapshot()
  })

  test('_.if(UUID(), () => say("hi")) serializes known, random UUID correctly', () => {
    const result = compile('known_random_uuid', () => {
      const item_display = UUID()
      _.if(item_display, () => say('hi'))
    })

    expect(mcfunctionBody(result, 'known_random_uuid')).not.toContain('[')
  })

  test('_.if(Data("entity", UUID(), "foo"), () => say("hi")) serializes known, random UUID correctly', () => {
    const result = compile('data_point_exists_known_random_uuid', () => {
      const item_display = UUID()
      const foo_data = Data('entity', item_display, `foo`)
      const bar_data = Data('entity', item_display, `bar`)
      _.if(foo_data, () => bar_data.set(foo_data))
    })

    expect(mcfunctionBody(result, 'data_point_exists_known_random_uuid')).not.toContain('[')
  })
})
