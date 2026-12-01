import * as util from 'util'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathNode } from './MathNode'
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

  // TODO: Determine whether this needs to exist when the body exists
  allNodes?: MathNode[]

  /**
   * The per-class node counters behind the `ClassName<N>` logging format.
   */
  perClassCounters?: Map<string, number>

  /**
   * How many nodes were created while this container was the active
   * math context.
   *
   * A branch uses this to tell whether its body had any statement at
   * all: a body that only MUTATES a handle (`x.add(1)`) leaves the
   * clause's own `body` empty (the mutation is a chain node, not a
   * statement in the body).
   */
  createdNodeCount = 0

  constructor(sandstoneCore: SandstoneCore) {
    super(sandstoneCore)
  }

  get body(): MathNode[] {
    return this._body
  }

  set body(body: MathNode[]) {
    this._body = body
  }

  // TODO: Determine whether its safe to move this to the constructor
  initTrail() {
    this.allNodes = []
    this.perClassCounters = new Map()
  }

  generateBody(callback: () => void): MathNode[] {
    const stack = this.sandstoneCore.mathStack
    stack.push(this)
    try {
      callback()
    } finally {
      stack.pop()
    }
    return this.body
  }

  append<NODE extends MathNode>(node: NODE): NODE
  append<NODES extends MathNode[]>(...nodes: NODES): NODES
  append(...nodes: MathNode[]) {
    for (const node of nodes) {
      node.parent = this
    }
    this.body.push(...nodes)
    return nodes.length === 1 ? nodes[0] : nodes
  }

  prepend<NODE extends MathNode>(node: NODE): NODE
  prepend<NODES extends MathNode[]>(...nodes: NODES): NODES
  prepend(...nodes: MathNode[]) {
    for (const node of nodes) {
      node.parent = this
    }
    this.body.unshift(...nodes)
    return nodes.length === 1 ? nodes[0] : nodes
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this.body, depth, getIndent(options), this)
  }
}