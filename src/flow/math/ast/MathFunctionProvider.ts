import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { FloatNumberProviderClass, IntegerNumberProviderClass } from 'sandstone/core'
import type { MathExpressionNode } from './MathExpressionNode'
import type { MathFunctionNode } from './MathFunctionNode'
import { MathFrame } from './MathFrame'
import { MathNode } from './MathNode'
import { computeOutputsRecord } from './MathFunctionAst'
import { handleFromInput } from '../input'
import type { MathInput } from '../input'
import { runDefaultMathVisitors } from '../visitors'
import { compileFloatProvider, compileIntProvider } from '../compile/mathProviderCompiler'
import { registerProvider } from '../compile/providerSplitter'
import { resolveResultExpression } from '../compile/mathPlan'

/** Provider output path for `_.Math(...).toProvider(...)`. */
export function toNumberProvider(
  core: SandstoneCore,
  resourceKey: string,
  providerIndex: number,
  outputs: unknown,
  args: readonly unknown[],
  buildAst: (
    rebound: unknown,
    reboundStarts: MathExpressionNode[],
    rootFrame: MathFrame,
  ) => MathFunctionNode,
): FloatNumberProviderClass | IntegerNumberProviderClass {
  const schema = computeOutputsRecord(outputs)
  if (schema.kind !== 'scalar') {
    throw new Error(
      '[SandstoneMath#toProvider] A math block with multiple outputs cannot become a single number provider.',
    )
  }

  const inputFrame = new MathFrame(core, null)
  const rebound = MathNode.withFrame(
    inputFrame,
    () => args.map((i) => handleFromInput(core, i as MathInput)),
    { record: false },
  )
  const reboundStarts = rebound.map((h) => h.startNode)
  const node = buildAst(rebound, reboundStarts, inputFrame)

  runDefaultMathVisitors(node)
  const expression = resolveResultExpression(node)
  if (expression === undefined) {
    throw new Error(
      'Math.toProvider: the math block has no returned expression to convert.',
    )
  }

  const name = `math_${resourceKey}_provider_${providerIndex}`
  const family = schema.value === 'integer' ? 'integer' : 'float'
  const compiled = family === 'integer'
    ? compileIntProvider(expression)
    : compileFloatProvider(expression)
  return registerProvider(core, family, name, compiled)
}
