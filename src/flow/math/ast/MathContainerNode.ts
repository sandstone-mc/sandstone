import * as util from 'util'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathNode } from './MathNode'
import { MathFrame } from './MathFrame'
import {
  MATH_NODE_DEFAULT_DEPTH,
  formatMath,
  getIndent,
} from './inspectHelpers'

export abstract class MathContainerNode extends MathNode {
  /** Type guard. */
  static is(node: unknown): node is MathContainerNode {
    return node instanceof MathContainerNode
  }

  _body: MathNode[] = []

  /**
   * The frame that owns this container's body trail and is the lexical
   * provenance of nodes constructed in that body.
   *
   * Nested containers get a new child frame; the math function's root
   * frame is bound to it and doubles as its `bodyFrame`.
   *
   * A transform may drain a body trail and move its nodes into an outer
   * trail (loop unrolling does). `bodyFrame` then remains as the moved
   * nodes' provenance with an empty trail — see `MathFrame`.
   */
  readonly bodyFrame: MathFrame

  constructor(sandstoneCore: SandstoneCore, explicitFrame?: MathFrame) {
    super(sandstoneCore, explicitFrame)
    this.bodyFrame = explicitFrame ?? new MathFrame(sandstoneCore, this.frame).bind(this)
  }

  get body(): MathNode[] {
    return this._body
  }

  set body(body: MathNode[]) {
    this._body = body
    this.adoptChildren(body)
  }

  override children(): MathNode[] {
    return this._body
  }

  generateBody(callback: () => void): MathNode[] {
    this.bodyFrame.run(callback)
    return this.body
  }

  append<NODE extends MathNode>(node: NODE): NODE
  append<NODES extends MathNode[]>(...nodes: NODES): NODES
  append(...nodes: MathNode[]) {
    this.adoptChildren(nodes)
    this.body.push(...nodes)
    return nodes.length === 1 ? nodes[0] : nodes
  }

  prepend<NODE extends MathNode>(node: NODE): NODE
  prepend<NODES extends MathNode[]>(...nodes: NODES): NODES
  prepend(...nodes: MathNode[]) {
    this.adoptChildren(nodes)
    this.body.unshift(...nodes)
    return nodes.length === 1 ? nodes[0] : nodes
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this.body, depth, getIndent(options), this)
  }
}
