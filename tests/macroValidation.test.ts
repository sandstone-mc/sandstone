import { describe, expect, test } from 'bun:test'
import type { DataPointClass } from '../dist/exports/index.js'
import { compile } from './utils/index.js'

describe('MCFunctionNode macro usage validation', () => {
  test('warns once for all unused macro env/params with the declaration trace', () => {
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    }

    try {
      compile('unused_macro_vars', (pack) => {
        const envA = pack.DataVariable()
        const envB = pack.DataVariable()
        const param = pack.DataVariable()

        const fn = pack.MCFunction(
          'macro_unused',
          [envA, envB],
          (_self: unknown, _param: DataPointClass) => {
            pack.commands.say('hello')
          },
        )
        fn(param)
      })
    } finally {
      console.warn = originalWarn
    }

    const macroWarnings = warnings.filter((warning) => warning.includes('[MCFunctionNode#getValue]'))

    expect(macroWarnings).toHaveLength(1)
    expect(macroWarnings[0]).toContain('macro_unused')
    expect(macroWarnings[0]).toContain('were not used')

    const unusedList = macroWarnings[0].split('were not used: ')[1].split('\n')[0]
    expect(unusedList.split(', ')).toHaveLength(3)

    expect(macroWarnings[0]).not.toContain('<unknown>')
    expect(macroWarnings[0]).toMatch(/@ .+:\d+:\d+/)
  })
})
