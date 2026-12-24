import type { MathFunctionNode } from './MathFunctionNode'
import {
  MathIfNode,
  MathReturnNode,
  MathSwitchNode,
} from './nodes/control'

export type RootBranch = MathIfNode | MathSwitchNode

export interface RootFlow {
  branches: RootBranch[]
  returnNode?: MathReturnNode
}

/**
 * The effective root-level flow of a math function under early-return
 * semantics: branch structures up to the first unconditional top-level
 * `return`, which becomes the fallback value. Anything after that return is
 * unreachable and ignored.
 */
export function rootFlow(fn: MathFunctionNode): RootFlow {
  const branches: RootBranch[] = []
  for (const node of fn.body) {
    if (MathReturnNode.is(node)) return { branches, returnNode: node }
    if (MathIfNode.is(node) || MathSwitchNode.is(node)) branches.push(node)
  }
  return { branches }
}
