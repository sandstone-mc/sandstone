import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathExpressionNode } from './MathExpressionNode'
import type { MathFunctionNode, MathFunctionOutputs } from './MathFunctionNode'
import type { MathNode } from './MathNode'
import { MathContainerNode } from './MathContainerNode'
import {
  MathFlowClauseNode,
  MathIfNode,
  MathLoopNode,
  MathReturnNode,
  MathSwitchNode,
} from './nodes/control'
import type { MathReturnSnapshot } from './nodes/control'

function collectReturnsInBody(body: readonly MathNode[], out: MathReturnNode[]): void {
  for (const node of body) {
    collectReturns(node, out)
  }
}

function collectReturns(node: MathNode, out: MathReturnNode[]): void {
  if (MathReturnNode.is(node)) {
    out.push(node)
    return
  }
  if (MathIfNode.is(node)) {
    let clause: MathFlowClauseNode | undefined = node
    while (clause) {
      collectReturnsInBody(clause.body, out)
      clause = clause.nextFlowNode
    }
    return
  }
  if (MathSwitchNode.is(node)) {
    for (const switchCase of node.staticCases) {
      collectReturnsInBody(switchCase.body, out)
    }
    for (const switchCase of node.conditionCases) {
      collectReturnsInBody(switchCase.body, out)
    }
    if (node.defaultCase) collectReturnsInBody(node.defaultCase.body, out)
    return
  }
  if (MathLoopNode.is(node)) {
    collectReturnsInBody(node.body, out)
    return
  }
  if (MathContainerNode.is(node)) {
    collectReturnsInBody(node.body, out)
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
  )
}

/**
 * Validate one return snapshot against the math block's output schema. Called
 * directly by `_.return` so bad values error at the call site, and again by
 * the AST-wide pass as a safety net.
 */
export function validateMathReturnValue(
  outputs: MathFunctionOutputs,
  value: MathReturnSnapshot,
): void {
  if (outputs.kind === 'scalar') {
    if (MathExpressionNode.is(value)) return
    throw new Error(
      'Math: a scalar math block must return a single value, not a record.',
    )
  }

  const expectedFields = Object.keys(outputs.fields)
  const expectedList = expectedFields.map((field) => `'${field}'`).join(', ')
  if (!isPlainRecord(value)) {
    throw new Error(
      `Math: a record math block must return an object with fields ${expectedList}.`,
    )
  }
  for (const field of expectedFields) {
    if (!Object.prototype.hasOwnProperty.call(value, field)) {
      throw new Error(
        `Math: the returned record is missing field '${field}'. `
        + 'A record math block must return every output field.',
      )
    }
    if (!MathExpressionNode.is(value[field])) {
      throw new Error(
        `Math: the returned record field '${field}' is not a value.`,
      )
    }
  }
  for (const field of Object.keys(value)) {
    if (!Object.prototype.hasOwnProperty.call(outputs.fields, field)) {
      throw new Error(
        `Math: the returned record has unknown field '${field}'.`,
      )
    }
  }
}

/** Validate a return snapshot against the function currently being built. */
export function validateReturnForActiveFunction(
  core: SandstoneCore,
  value: MathReturnSnapshot,
): void {
  const frame = core.mathStack[core.mathStack.length - 1]
  if (!frame?.isBound) return
  const fn = frame.function
  validateMathReturnValue(fn.outputs, value)
}

/**
 * Validate every `MathReturnNode` snapshot in a math function against its
 * output schema. Runs at AST build time, before transforms or lowering, so
 * malformed returns fail with a direct error instead of surfacing later as a
 * missing provider or confusing downstream failure.
 */
export function validateMathReturns(fn: MathFunctionNode): void {
  const returns: MathReturnNode[] = []
  collectReturnsInBody(fn.body, returns)
  for (const ret of returns) {
    validateMathReturnValue(fn.outputs, ret.value)
  }
}
