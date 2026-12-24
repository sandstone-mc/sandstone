import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { FloatNumberProviderClass, IntegerNumberProviderClass } from 'sandstone/core'
import type { MathFunctionNode } from './MathFunctionNode'
import { applyInputBinding, computeOutputsRecord } from './MathFunctionAst'
import { bindMathInputs } from '../input'
import type { MathInput, MathInputBinding } from '../input'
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
  buildAst: (binding: MathInputBinding) => MathFunctionNode,
): FloatNumberProviderClass | IntegerNumberProviderClass {
  const schema = computeOutputsRecord(outputs)
  if (schema.kind !== 'scalar') {
    throw new Error(
      '[SandstoneMath#toProvider] A math block with multiple outputs cannot become a single number provider.',
    )
  }

  const binding = bindMathInputs(core, args as readonly MathInput[])
  const node = buildAst(binding)
  applyInputBinding(node, binding)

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
