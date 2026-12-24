import * as util from 'util'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathConditionNode } from './MathConditionNode'
import type { MathNode } from './MathNode'
import { MATH_NODE_DEFAULT_DEPTH, formatMath, getIndent } from './inspectHelpers'

export abstract class MathConditionContainerNode extends MathConditionNode {
  _body: MathConditionNode[] = []

  constructor(sandstoneCore: SandstoneCore) {
    super(sandstoneCore)
  }

  get body(): MathConditionNode[] {
    return this._body
  }

  set body(body: MathConditionNode[]) {
    this._body = body
    this.adoptChildren(body)
  }

  override children(): MathNode[] {
    return this._body
  }

  append<NODE extends MathConditionNode>(node: NODE): NODE
  append<NODES extends MathConditionNode[]>(...nodes: NODES): NODES
  append(...nodes: MathConditionNode[]) {
    this.adoptChildren(nodes)
    this.body.push(...nodes)
    return nodes.length === 1 ? nodes[0] : nodes
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this._body, depth, getIndent(options), this)
  }
}