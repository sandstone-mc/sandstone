import { MathNode } from '../ast/MathNode'
import type { MathFrame } from '../ast/MathFrame'
import type { MathAnalyses } from '../ast/MathAnalyses'
import { MathContainerNode } from '../ast/MathContainerNode'
import { MathFunctionNode } from '../ast/MathFunctionNode'
import {
  MathStaticCaseNode,
  MathConditionCaseNode,
  MathDefaultCaseNode,
  MathElseIfNode,
  MathElseNode,
  MathIfNode,
  MathLoopNode,
  MathReturnNode,
  MathSwitchNode,
} from '../ast/nodes/control'
import { AggregateNode, BinaryOpNode, UnaryOpNode } from '../ast/nodes/operators'
import { ConversionNode } from '../ast/nodes/conversion'
import { ConditionalNode } from '../ast/nodes/conditional'
import {
  AndConditionNode,
  ComparisonConditionNode,
  McfunctionCheckConditionNode,
  NotConditionNode,
  OrConditionNode,
  PredicateRefConditionNode,
} from '../ast/nodes/conditions'
import {
  CopyNode,
  EnchantmentLevelNode,
  EnvironmentAttributeNode,
  LiteralNode,
  LoopIteratorNode,
  PickNode,
  RandomNode,
  ScoreboardRefNode,
  StorageRefNode,
} from '../ast/nodes/leaves'

function collectFrames(root: MathFrame): MathFrame[] {
  const frames: MathFrame[] = []
  const walk = (frame: MathFrame) => {
    frames.push(frame)
    for (const child of frame.children) walk(child)
  }
  walk(root)
  return frames
}

/**
 * Base class for math AST visitors.
 *
 * ## Transform modes
 *
 * A visitor edits nodes in one of two explicit ways:
 *
 * - **Replacement** — return a new node built through the `rebuild()`
 *   contract (`visitChildren` does this for you). The runner caches the
 *   replacement, orphans the replaced node, and claims nodes created during
 *   the visit. Prefer this when the transform doesn't need node identity.
 *
 * - **In-place** — rewrite the node's child fields through
 *   `visitChildrenInPlace` / `mapChildrenInPlace` and return the same node.
 *   Use this only when identity matters (handles and return snapshots point
 *   at these node objects). Child replacements discovered via `visit()` are
 *   still orphaned centrally.
 *
 * A transform should never hand-wire `parent` pointers: `replaceChildren`,
 * `rebuild` constructors and the runner maintain them.
 */
export abstract class MathVisitor {
  protected _fn!: MathFunctionNode
  /** The frame whose trail this pass owns (`fn.frame`). */
  protected _ownerFrame!: MathFrame
  private _visitCache = new Map<MathNode, MathNode>()
  private _passOrphans = new Set<MathNode>()
  private _passCreated = new Set<MathNode>()

  /**
   * Called by `run(fn)` AFTER the pass completes. Subclasses override for cleanup. Default: no-op.
   */
  onEnd(_fn: MathFunctionNode): void {}

  /**
   * Called by `run(fn)` BEFORE the pass starts. Subclasses override for setup (e.g. build caches from `fn.frame.trail`). Default: no-op.
   */
  onStart(_fn: MathFunctionNode): void {
  }

  protected orphan(node: MathNode): void {
    this._passOrphans.add(node)
  }

  /** Take ownership of a replacement node into the flow trail. */
  protected claim(node: MathNode): void {
    this._ownerFrame.claim(node)
  }

  protected beginPass(fn: MathFunctionNode): void {
    this._fn = fn
    this._ownerFrame = fn.frame
    this._visitCache.clear()
    this._passOrphans.clear()
    this._passCreated.clear()
  }

  protected runRootPass(fn: MathFunctionNode = this._fn): boolean {
    const trail = this._ownerFrame.trail
    let changed = false
    for (let i = 0; i < trail.length; i++) {
      const node = trail[i]
      if (this._passOrphans.has(node)) continue
      const replacement = this.visit(node)
      if (replacement === node) continue
      changed = true
      this.orphan(node)
      if (!trail.includes(replacement)) {
        trail[i] = replacement
      }
    }
    return changed
  }

  protected flushPass(): boolean {
    const changed = this._passOrphans.size > 0 || this._passCreated.size > 0
    if (this._passOrphans.size > 0) {
      for (const frame of collectFrames(this._ownerFrame)) {
        frame.retainOwned((node) => !this._passOrphans.has(node))
      }
    }
    for (const created of this._passCreated) {
      if (this._passOrphans.has(created)) continue
      this.claim(created)
    }
    return changed
  }

  /**
   * Run this visitor against a math function's flow trail, bracketed by
   * `onStart` / `onEnd` so the lifecycle matches `MathAnalysisVisitor`.
   */
  run(fn: MathFunctionNode): void {
    this.onStart(fn)
    try {
      this.execute(fn)
    } finally {
      this.onEnd(fn)
    }
  }

  /**
   * The body of one visitor run. Default is a single replacement pass;
   * fixed-point transforms override this to run until convergence.
   */
  protected execute(fn: MathFunctionNode): void {
    this.beginPass(fn)
    this.runRootPass(fn)
    this.flushPass()
  }

  /**
   * Entry point: dispatch by concrete node type. Returns the replacement
   * node (same instance for pass-through). Results are cached per pass so
   * a node reached both by a parent walk and by the root trail is
   * transformed exactly once.
   */
  visit(node: MathNode): MathNode {
    const cached = this._visitCache.get(node)
    if (cached !== undefined) return cached
    // The replacement is constructed in the replaced node's provenance frame,
    // but is not recorded there — `flushPass` claims it into `_ownerFrame`'s
    // trail.
    const result = MathNode.withFrame(
      node.frame,
      () => this.dispatchVisit(node),
      {
        record: false,
        onCreate: (created) => this._passCreated.add(created),
      },
    )
    this._visitCache.set(node, result)
    if (result !== node) {
      result.parent = node.parent
      this.orphan(node)
    }
    return result
  }

  /**
   * Dispatch to `visit<TypeName>` when the visitor defines it, otherwise
   * fall back to `genericVisit`. New node types get generic traversal for
   * free via `children()` / `rebuild()`; a visitor only declares methods for
   * the types it actually special-cases.
   */
  private dispatchVisit(node: MathNode): MathNode {
    const handler = (this as unknown as Record<string, unknown>)[`visit${node.type}`]
    if (typeof handler === 'function') {
      return (handler as (this: MathVisitor, node: MathNode) => MathNode).call(this, node)
    }
    return this.genericVisit(node)
  }

  /**
   * Default recursion into children. Containers update their body in place;
   * every other node is rebuilt through the `children()` / `rebuild()`
   * contract only when a child actually changed.
   */
  genericVisit<N extends MathNode>(node: N): N {
    if (MathContainerNode.is(node)) {
      this.visitBodyInPlace(node)
      return node
    }
    return this.visitChildren(node)
  }

  /** Visit each child of a container body, replacing entries in place. */
  protected visitBodyInPlace(container: MathContainerNode): void {
    const body = container.body
    for (let i = 0; i < body.length; i++) {
      const child = body[i]
      const next = this.visit(child)
      if (next !== child) {
        body[i] = next as typeof body[0]
        next.parent = container
      }
    }
  }

  /**
   * Replacement mode: visit each child and rebuild `node` when a child
   * changed. Never mutates `node`.
   */
  protected visitChildren<N extends MathNode>(node: N): N {
    return node.mapChildren((child) => this.visit(child)) as N
  }

  /**
   * In-place mode: visit each child and rewrite child fields via
   * `replaceChildren`, preserving `node`'s identity. Use when references to
   * the node itself must stay valid.
   */
  protected visitChildrenInPlace<N extends MathNode>(node: N): N {
    node.mapChildrenInPlace((child) => this.visit(child))
    return node
  }

  visitMathIfNode(node: MathIfNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathElseIfNode(node: MathElseIfNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathElseNode(node: MathElseNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathReturnNode(node: MathReturnNode): MathNode {
    return node
  }
  visitMathSwitchNode(node: MathSwitchNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathStaticCaseNode(node: MathStaticCaseNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathConditionCaseNode(node: MathConditionCaseNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathDefaultCaseNode(node: MathDefaultCaseNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathLoopNode(node: MathLoopNode): MathNode {
    return this.genericVisit(node)
  }
  visitMathFunctionNode(node: MathFunctionNode): MathNode {
    return this.genericVisit(node)
  }

  visitLiteralNode(_node: LiteralNode): MathNode {
    return _node
  }
  visitLoopIteratorNode(_node: LoopIteratorNode): MathNode {
    return _node
  }
  visitCopyNode(node: CopyNode): MathNode {
    return this.visitChildren(node)
  }
  visitStorageRefNode(node: StorageRefNode): MathNode {
    return node
  }
  visitScoreboardRefNode(node: ScoreboardRefNode): MathNode {
    return node
  }
  visitRandomNode(node: RandomNode): MathNode {
    return node
  }
  visitPickNode(node: PickNode): MathNode {
    return node
  }
  visitEnchantmentLevelNode(node: EnchantmentLevelNode): MathNode {
    return node
  }
  visitEnvironmentAttributeNode(node: EnvironmentAttributeNode): MathNode {
    return node
  }
  visitBinaryOpNode(node: BinaryOpNode): MathNode {
    return this.visitChildren(node)
  }
  visitAggregateNode(node: AggregateNode): MathNode {
    return this.visitChildren(node)
  }
  visitUnaryOpNode(node: UnaryOpNode): MathNode {
    return this.visitChildren(node)
  }
  visitConversionNode(node: ConversionNode): MathNode {
    return node
  }
  visitConditionalNode(node: ConditionalNode): MathNode {
    return this.visitChildren(node)
  }

  visitComparisonConditionNode(node: ComparisonConditionNode): MathNode {
    return node
  }
  visitAndConditionNode(node: AndConditionNode): MathNode {
    return node
  }
  visitOrConditionNode(node: OrConditionNode): MathNode {
    return node
  }
  visitNotConditionNode(node: NotConditionNode): MathNode {
    return node
  }
  visitPredicateRefConditionNode(node: PredicateRefConditionNode): MathNode {
    return node
  }
  visitMcfunctionCheckConditionNode(node: McfunctionCheckConditionNode): MathNode {
    return node
  }
}

export abstract class MathAnalysisVisitor<
  K extends keyof MathAnalyses = keyof MathAnalyses,
  TOutput = MathAnalyses[K],
> {
  abstract readonly key: K

  abstract analyze(fn: MathFunctionNode): TOutput

  /**
   * Called BEFORE `analyze(fn)`. Override for setup (e.g. build caches from `fn.frame.trail`). Default: no-op.
   */
  onStart(_fn: MathFunctionNode): void {}

  /**
   * Called by the runner AFTER `analyze(fn)`. Override for cleanup. Default: no-op.
   */
  onEnd(_fn: MathFunctionNode): void {}

  run(fn: MathFunctionNode): void {
    this.onStart(fn)
    try {
      const result = this.analyze(fn)
      ;(fn.analyses as Record<string, unknown>)[this.key] = result
    } finally {
      this.onEnd(fn)
    }
  }
}
