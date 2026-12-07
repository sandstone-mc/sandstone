import path from 'path'
import { CommandNode } from 'sandstone/core/nodes'
import { CommandArguments } from '../../commands/helpers'
import { setParentTestMCFunction } from './_throwable'
import type { TestMCFunctionNode } from '../mcfunction'
import type { TestLogLevel } from '../test'
import { Score } from '../../variables/Score'
import { DataPointClass } from '../../variables/Data'
import { DataPointPickClass } from '../../core/Macro'

export interface LogExtra {
  name: string
  type: 'score' | 'data'
  /** Human-readable location the IDE / surfaces link back to.
   *  For scores: the objective name (e.g. `__sandstone`). For data:
   *  `<type> <target>` (e.g. `storage __sandstone:variable`). */
  source: string
  /** The player name for scores (e.g. `anon_kZZpDK67_0`), the NBT path
   *  for data (e.g. `anon_kZZpDK67_0`). */
  target: string
}

/**
 * Separates the JSON payload from the resolved extra values in the flattened log line.
 */
export const LOG_VALUE_SEPARATOR = '\u0000'

/**
 * The text component the `log` command resolves into an extra's value:
 * a `score` component for scores, an `nbt` component for data points.
 */
function extraValueComponent(extra: LogExtra) {
  if (extra.type === 'score') {
    return { score: { name: extra.target, objective: extra.source } }
  }
  // `source` is `<type> <target>` — the nbt component names the holder by type.
  const spaceIndex = extra.source.indexOf(' ')
  return {
    nbt: extra.target,
    [extra.source.slice(0, spaceIndex)]: extra.source.slice(spaceIndex + 1),
  }
}

export class TestLogCommandNode extends CommandNode {
  command = 'log'

  readonly testExclusive: boolean = true

  parentTestMCFunction?: TestMCFunctionNode

  userPayload: { message: string, level: TestLogLevel } = { message: '', level: 'info' }

  extras: LogExtra[] = []

  testID: string = ''

  getValue() {
    const parentSegments = this.parentTestMCFunction!.resource.path

    const traceFile = path.join(
      process.cwd(),
      '.sandstone',
      'output',
      'datapack',
      'data',
      parentSegments[0],
      path.sep,
      parentSegments.slice(1).join(path.sep) + '.mcfunction',
    )
    const traceLine = this.parentTestMCFunction!.currentIndex + 1

    const serverTrace = {
      blame: 'log',
      file: traceFile,
      line: traceLine,
      column: 0,
    }
    const stack = this.commandStackTrace?.[0]
    const buildTrace = stack
      ? { blame: 'Test#log', file: stack.file, line: stack.line, column: stack.column }
      : undefined

    this.sandstoneCore.pack.Test.registerLogTrace(
      this.testID,
      {
        server_trace: serverTrace,
        ...(buildTrace !== undefined ? { build_trace: buildTrace } : {}),
        extras: this.extras,
      },
    )

    // Hand-built text component for PackTest's `log <text component>` command:
    // the pieces concatenate into one JSON payload once the server flattens the
    // component. Sandstone's `parseJSONText` handling is deliberately bypassed.
    const { message, level } = this.userPayload
    const pieces: unknown[] = [
      '{',
      `"message": ${JSON.stringify(message)},`,
      `"level": ${JSON.stringify(level)},`,
      `"extras": [${this.extras.map((extra) => JSON.stringify({ name: extra.name, type: extra.type })).join(',')}],`,
      `"trace": ${this.testID}`,
      '}',
    ]
    // The values can't ride inside the payload — a compound or list flattens to
    // SNBT, which isn't valid JSON — so each one trails the payload behind a
    // NUL, in `extras` order, as a component the `log` command resolves.
    for (const extra of this.extras) {
      pieces.push(LOG_VALUE_SEPARATOR, extraValueComponent(extra))
    }
    this.args[0] = JSON.stringify(pieces)
    return super.getValue()
  }
}

export class TestLogCommand extends CommandArguments<typeof TestLogCommandNode> {
  protected NodeType = TestLogCommandNode

  log = (
    payload: { message: string, level: TestLogLevel },
    extras: Record<string, Score | DataPointClass | DataPointPickClass> = {},
  ) => {
    const command = this.finalCommandWithStackTrace([''])
    command.node.testID = this.sandstoneCore.pack.Test.allocateLogTraceID()
    command.node.userPayload = payload
    setParentTestMCFunction(this.sandstoneCore, command.node)

    const entries = Object.entries(extras)
    if (entries.length !== 0) {
      // The values are read by the `log` command itself, through the score /
      // nbt components `getValue` builds — PackTest suppresses the output of
      // ordinary commands, so a `scoreboard players get` / `data get` here
      // would report nothing.
      for (const [name, value] of entries) {
        if (value instanceof Score) {
          command.node.extras.push({
            name,
            type: 'score',
            source: value.objective.name,
            target: value.target.toString(),
          })
          continue
        }
        const dataPoint = value instanceof DataPointClass ? value : value._toDataPoint()
        command.node.extras.push({
          name,
          type: 'data',
          source: `${dataPoint.type} ${dataPoint.currentTarget}`,
          target: dataPoint.path,
        })
      }
    }
    return command
  }
}
