import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MathContainerNode } from './MathContainerNode'
import type { MathFunctionNode } from './MathFunctionNode'
import type { MathNode } from './MathNode'

/**
 * A math frame is both a lexical scope for node construction and the
 * owner of a `trail` — the ordered list of AST nodes that make up that
 * frame's flow.
 *
 * Provenance vs. trail ownership
 * ------------------------------
 * These two roles are deliberately separate, and transforms make them
 * diverge:
 *
 * - `MathNode.frame` is PROVENANCE — the frame active when the node was
 *   constructed (or the provenance of the node it replaced). It never
 *   changes, and answers "where was this written?". Frames are linked
 *   lexically, so `frame.function` always resolves to the math function
 *   the node belongs to, even after transforms.
 *
 * - `MathFrame.trail` is OWNERSHIP — the ordered flow log read by
 *   visitors and analyses. A transform may move a node into another
 *   frame's trail without touching its provenance. Loop unrolling is the
 *   main example: it drains `loop.bodyFrame.trail` into the trail of the
 *   frame that owns the loop statement (`loop.frame`), so the unrolled
 *   iterations sit in program order with the rest of the flow. The moved
 *   nodes keep `loop.bodyFrame` as provenance, and that frame stays in
 *   the frame tree as a child with an empty trail.
 *
 * Visitor replacements work the same way: they are constructed in the
 * replaced node's provenance frame, then claimed into the enclosing
 * math function's trail.
 *
 * The methods below are the only place that should mutate `trail`, so
 * ownership transfer stays explicit.
 */
export class MathFrame {
  /**
   * Nodes this frame OWNS, in flow order.
   *
   * Ownership is not the same as provenance (`MathNode.frame`): a node
   * can be owned by this trail while naming a different frame as its
   * provenance (see the class docs). Read this for flow order; read
   * `node.frame` for where the node came from.
   */
  readonly trail: MathNode[] = []
  readonly perClassCounters = new Map<string, number>()
  readonly children: MathFrame[] = []
  createdNodeCount = 0
  private _container: MathContainerNode | null = null

  constructor(
    readonly sandstoneCore: SandstoneCore,
    readonly parent: MathFrame | null,
  ) {
    parent?.children.push(this)
  }

  bind(container: MathContainerNode): this {
    this._container = container
    return this
  }

  /** The container whose body this frame represents. */
  get container(): MathContainerNode {
    if (this._container === null) {
      throw new Error('MathFrame: frame has not been bound to a container')
    }
    return this._container
  }

  get isBound(): boolean {
    return this._container !== null
  }

  /**
   * The math function this frame lexically belongs to (the root frame's
   * container). Follows the provenance parent chain, so it stays valid even
   * after a transform drains this frame's trail.
   */
  get function(): MathFunctionNode {
    let frame: MathFrame = this
    while (frame.parent) frame = frame.parent
    return frame.container as MathFunctionNode
  }

  isFunctionFrame(): boolean {
    return this.parent === null && this._container !== null
  }

  record(node: MathNode): void {
    this.createdNodeCount++
    this.ensureIndexed(node)
    this.trail.push(node)
  }

  private ensureIndexed(node: MathNode): void {
    const cls = node.constructor.name
    const index = this.perClassCounters.get(cls) ?? 0
    node.index = index
    this.perClassCounters.set(cls, index + 1)
  }

  /** Take ownership of a node that bypassed normal construction recording (transform replacement). */
  claim(node: MathNode): void {
    if (this.trail.includes(node)) return
    this.ensureIndexed(node)
    this.trail.push(node)
  }

  /** Put a pre-built node (a math input start node, an output ref) in front of the trail. */
  adoptFront(node: MathNode): void {
    if (this.trail.includes(node)) return
    this.ensureIndexed(node)
    this.trail.unshift(node)
  }

  /** Give up ownership of every node, returning them in their prior order. */
  drain(): MathNode[] {
    const nodes = [...this.trail]
    this.trail.length = 0
    return nodes
  }

  /** Replace an owned node with `replacements`, which this frame now owns. */
  replaceOwned(node: MathNode, replacements: readonly MathNode[]): void {
    const at = this.trail.indexOf(node)
    if (at >= 0) {
      this.trail.splice(at, 1, ...replacements)
    } else {
      this.trail.push(...replacements)
    }
  }

  /** Keep only owned nodes matching `keep`; returns whether the trail changed. */
  retainOwned(keep: (node: MathNode) => boolean): boolean {
    const kept = this.trail.filter(keep)
    if (kept.length === this.trail.length) return false
    this.trail.length = 0
    this.trail.push(...kept)
    return true
  }

  /** Run `callback` with this frame as the active construction frame. */
  run<T>(callback: () => T): T {
    const stack = this.sandstoneCore.mathStack
    const depth = stack.length
    stack.push(this)
    try {
      return callback()
    } finally {
      stack.length = depth
    }
  }
}
