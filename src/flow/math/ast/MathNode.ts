import * as util from 'util'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathFrame } from './MathFrame'

export interface MathConstructionContext {
  frame: MathFrame
  record?: boolean
  onCreate?: (node: MathNode) => void
}

export abstract class MathNode {
  parent?: MathNode

  internal?: boolean

  index?: number

  type = this.constructor.name

  /**
   * The frame this node was constructed in — its lexical PROVENANCE.
   *
   * Provenance answers "where was this written?" and never changes. It is
   * NOT the same as trail ownership: transforms can move a node into a
   * different frame's `trail` while its `frame` stays put (loop unrolling
   * flattens body nodes into the enclosing trail; visitor replacements
   * are claimed by the flow frame they were created for). See
   * `MathFrame` for the full distinction. `frame.function` always resolves
   * to the math function that owns this node.
   */
  readonly frame: MathFrame

  private static _constructionStack: MathConstructionContext[] = []

  /**
   * Construct nodes with an explicit provenance frame, optionally without
   * recording them in that frame's trail (transforms claim their own
   * replacements into the flow frame's trail centrally).
   */
  static withFrame<T>(
    frame: MathFrame,
    callback: () => T,
    options?: Omit<MathConstructionContext, 'frame'>,
  ): T {
    const context: MathConstructionContext = { frame, ...options }
    MathNode._constructionStack.push(context)
    try {
      return callback()
    } finally {
      MathNode._constructionStack.pop()
    }
  }

  constructor(public sandstoneCore: SandstoneCore, explicitFrame?: MathFrame) {
    if (explicitFrame) {
      this.frame = explicitFrame
      return
    }
    const context = MathNode._constructionStack[MathNode._constructionStack.length - 1]
    const stack = sandstoneCore.mathStack
    const frame = context?.frame ?? stack[stack.length - 1]
    if (!frame) {
      this.frame = new MathFrame(sandstoneCore, null)
      return
    }
    this.frame = frame
    if (context) {
      if (context.record) frame.record(this)
      context.onCreate?.(this)
    } else {
      frame.record(this)
    }
  }

  /**
   * The node's direct child nodes, in rebuild order.
   *
   * Non-node payloads (handles, numbers, callbacks) are omitted, so the
   * result order matches what `rebuild` and `replaceChildren` expect.
   * Leaf nodes return an empty list (the default).
   */
  children(): MathNode[] {
    return []
  }

  /**
   * Build a copy of this node with `children` in place of `this.children()`.
   * All non-child metadata (op, kind, payload, ...) is preserved.
   *
   * Implemented by every node that holds children (expressions, conditions,
   * return snapshots). Leaf nodes are immutable and return themselves. Control
   * containers are rebuilt through their constructors and transformed in place;
   * calling `rebuild` on one throws.
   */
  rebuild(children: readonly MathNode[]): MathNode {
    if (children.length > 0) {
      throw new Error(`${this.type}.rebuild(): this node does not support child replacement.`)
    }
    return this
  }

  /**
   * Replace child fields in place, preserving this node's identity. Used by
   * transforms that must keep references held elsewhere (handles, return
   * snapshots) valid. Returns `this`.
   */
  replaceChildren(children: readonly MathNode[]): this {
    if (children.length > 0) {
      throw new Error(`${this.type}.replaceChildren(): this node does not support child replacement.`)
    }
    return this
  }

  /** Map `map` over `children()`, rebuilding only when a child changed. */
  mapChildren(map: (child: MathNode) => MathNode): MathNode {
    const children = this.children()
    if (children.length === 0) return this
    let changed = false
    const next = children.map((child) => {
      const replacement = map(child)
      if (replacement !== child) changed = true
      return replacement
    })
    return changed ? this.rebuild(next) : this
  }

  /** Map `map` over `children()`, replacing child fields in place when changed. */
  mapChildrenInPlace(map: (child: MathNode) => MathNode): this {
    const children = this.children()
    if (children.length === 0) return this
    let changed = false
    const next = children.map((child) => {
      const replacement = map(child)
      if (replacement !== child) changed = true
      return replacement
    })
    if (changed) this.replaceChildren(next)
    return this
  }

  /** Point each child's `parent` at this node. */
  protected adoptChildren(children: readonly (MathNode | undefined)[]): void {
    for (const child of children) {
      if (child) child.parent = this
    }
  }

  getStructuralKey(): string {
    return this.constructor.name
  }

  get inspectClassName(): string {
    const ctor = this.constructor.name
    const coloredCtor = util.styleText('green', ctor)
    if (this.index === undefined) return coloredCtor
    const coloredIndex = util.styleText('green', String(this.index))
    return `${coloredCtor}<${coloredIndex}>`
  }
}
