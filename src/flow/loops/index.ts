import { TestMCFunctionNode } from 'sandstone/test'
import type { MCFunctionNode, SandstoneCore } from '../../core'
import { ContainerNode } from '../../core'
import type { ConditionNode } from '../conditions'

export class LoopNode extends ContainerNode {
  parentMCFunction: MCFunctionNode | TestMCFunctionNode

  /**
   * Optional path override for child MCFunctions, captured from `_.path(...)`.
   *
   * @internal
   */
  childPath?: string

  constructor(
    sandstoneCore: SandstoneCore,
    public condition: ConditionNode,
    public callback: () => void,
    public loopback: () => void,
  ) {
    super(sandstoneCore)

    const currentNode = this.sandstoneCore.getCurrentMCFunctionOrThrow()

    this.parentMCFunction = currentNode
    this.childPath = sandstoneCore.childPath

    if (callback.toString() !== '() => {}') {
      currentNode.balanceContext(this, () => {
        this.callback()
        this.loopback()
      })
    }
  }

  getValue = () => {
    throw new Error('Minecraft does not support loop statements. This must be postprocessed.')
  }
}

export * from './for_i'
export * from './for_of'
export * from './while'
