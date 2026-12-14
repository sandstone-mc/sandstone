import { ContainerCommandNode } from 'sandstone/core'
import type { SandstoneCore } from 'sandstone/core'
import type { Node } from 'sandstone/core/nodes'
import type { MCFunctionNode } from 'sandstone/core/resources/datapack/mcfunction'
import type { DataPointClass } from '../../../variables/Data'
import type { Score } from '../../../variables/Score'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import type { MathFunctionNode } from '../ast/MathFunctionNode'

export type SharedInputSlot =
  | {
      position: number
      kind: 'storage'
      callerDp: DataPointClass<'storage'>
      sharedDp: DataPointClass<'storage'>
    }
  | {
      position: number
      kind: 'score'
      // TODO: when compileMathExpressionToProvider gains a ScoreboardRefNode branch.
      callerScore: unknown
      sharedScore: unknown
    }

export class MathInvocationNode extends ContainerCommandNode {
  command = '__math_invocation' as const

  static is(node: unknown): node is MathInvocationNode {
    return node instanceof MathInvocationNode
  }

  public readonly mathFunction: MathFunctionNode

  /**
   * The MCFunction hosting the call site when `__call__` ran.
   */
  public readonly hostFunction: MCFunctionNode

  public callIdx = 0

  /**
   * Whether this invocation's storage paths use per-call suffixes
   * (`math_<id>_h_<handle>_<idx>`). False for the first (and
   * possibly only) call, true for subsequent ones.
   */
  public useCallNamespace = false

  public inputs: SharedInputSlot[] = []

  public reboundInputs: MathExpressionNode[] = []

  public scoreTarget: Score | undefined = undefined

  public fieldScoreTargets: Map<string, Score> = new Map()

  /** Where the scalar result should be written directly (`.data(target)`), if set. */
  public dataTarget: DataPointClass<'storage'> | undefined = undefined

  /** Where each record field's result should be written directly (`.data(target)`), if set. */
  public fieldDataTargets: Map<string, DataPointClass<'storage'>> = new Map()

  constructor(
    core: SandstoneCore,
    mathFunction: MathFunctionNode,
    hostFunction: MCFunctionNode,
  ) {
    super(core.pack)
    this.mathFunction = mathFunction
    this.hostFunction = hostFunction
    core.mathFunctions.add(mathFunction)
  }

  append = (node: Node): Node => {
    this.body.push(node)
    return node
  }

  // TODO: Give this an overload for the type and make it append instead.
  appendAll = (...nodes: Node[]): Node | Node[] => {
    this.body.push(...nodes)
    return nodes.length === 1 ? nodes[0] : nodes
  }
}
