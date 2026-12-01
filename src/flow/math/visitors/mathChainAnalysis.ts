import type { DataPointClass } from '../../../variables/Data'
import type { MathExpressionNode } from '../ast/MathExpressionNode'
import { MathExpressionNode as MathExpressionNodeClass } from '../ast/MathExpressionNode'
import { AggregateNode, BinaryOpNode } from '../ast/nodes/operators'
import { ConversionNode } from '../ast/nodes/conversion'
import { ConditionalNode } from '../ast/nodes/conditional'
import { RandomNode } from '../ast/nodes/leaves'
import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathNode } from '../ast/MathNode'
import { MathAnalysisVisitor } from './MathVisitor'

export interface ChainUpdate {
  handleName: string
  expression: MathExpressionNode
  statesBefore: Map<MathExpressionNode, MathExpressionNode>
  isFirst: boolean
}

export interface MathChainAnalysis {
  /**
   * Two flavours of root:
   *
   * - `InputRoots` - "no predecessor" leaves (CopyNode /
   *   LiteralNode / StorageRefNode from `_.float(input)` etc.).
   *   These are chain IDENTITIES (the baseline value the chain
   *   was constructed from). The incremental compiler MUST NOT
   *   substitute them with handle-storage reads; that would yield
   *   the LAST chain update's value rather than the baseline.
   *
   * - `chainStartRoots` - every currently-bound handle's
   *   `startNode` (the node created at handle construction time).
   *   These ARE independent chain ROOTS with their own allocated
   *   storage. Crucial for snapshot semantics: an inline
   *   `_.modulo(rx, val)` registers a chain-start root so its
   *   value gets captured to its own storage BEFORE the rx chain
   *   gets further mutated.
   */
  inputRoots: Set<MathExpressionNode>
  chainStartRoots: Set<MathExpressionNode>
  /**
   * Consumed only by an enclosing operator
   * (BinOp `operands[N>=1]`, Aggregate `inputs[N>=1]`). Excluded
   * from chain-root classification AND from being emitted as
   * standalone updates.
   */
  transients: Set<MathExpressionNode>
  /**
   * Per-update details in chronological (allNodes) order. The
   * compiler iterates this list when emitting `data modify ...
   * compute ... float <provider>` commands; `isFirst` selects
   * between full and incremental provider compilation per update.
   */
  updates: ChainUpdate[]
  /**
   * Stable per-root handle IDs (`h_0`, `h_1`, ...) assigned in
   * first-appearance order during the chronological walk. The
   * compiler uses these to namespace handle storage paths.
   */
  rootToId: Map<MathExpressionNode, string>
}

export class MathChainAnalysisVisitor extends MathAnalysisVisitor<MathChainAnalysis> {
  override readonly key = 'chain'

  override analyze(fn: MathFunctionNode): MathChainAnalysis {
    // -----------------------------------------------------------------------
    // Pass 1: classify roots and transients.
    // -----------------------------------------------------------------------

    const transients = new Set<MathExpressionNode>()
    for (const node of fn.allNodes) {
      if (BinaryOpNode.is(node)) {
        for (let i = 1; i < node.operands.length; i++) {
          const operand = node.operands[i]
          transients.add(operand)
          // A conversion at an operand position consumes the value it
          // wraps: mark that too, so the wrapped value stays inside
          // the enclosing operator's provider instead of being
          // materialised in its own handle storage.
          //
          // A conversion at the HEAD of a chain (index 0) is
          // different: the value it wraps is that chain's ROOT, and
          // the chain analysis has to see it.
          if (ConversionNode.is(operand)) {
            transients.add(operand.source)
          }
        }
      }
      if (AggregateNode.is(node)) {
        for (let i = 1; i < node.inputs.length; i++) {
          const input = node.inputs[i]
          transients.add(input)
          if (ConversionNode.is(input)) {
            transients.add(input.source)
          }
        }
      }
      if (ConditionalNode.is(node)) {
        // A conditional consumes BOTH of its branches — they are the
        // provider's `on_true` / `on_false`, not chains of their own.
        // (The generic "operands[1..]" rule above covers `on_false`;
        // `on_true` is the conditional's chain head, so it needs
        // marking explicitly.)
        //
        // EXCEPT when the conditional EXTENDS a chain: a branch
        // inside a loop body becomes `conditional(cond, newValue,
        // oldValue)`, and the `on_false` side is the chain's previous
        // state — an update of its own, not a value the conditional
        // swallows.
        transients.add(node.onTrue)
        if (fn.startNodes.has(node)) {
          transients.add(node.onFalse)
        }
      }
    }

    // `inputRoots` — "no predecessor" leaves (CopyNode /
    // LiteralNode / StorageRefNode from `_.float(input)` etc.).
    const inputRoots = new Set<MathExpressionNode>()
    for (const node of fn.allNodes) {
      if (!MathExpressionNodeClass.is(node)) continue
      if (transients.has(node)) continue
      const ast = node as {
        operands?: MathExpressionNode[]
        inputs?: MathExpressionNode[]
      }
      if (ast.operands?.[0] !== undefined) continue
      if (ast.inputs?.[0] !== undefined) continue
      inputRoots.add(node)
    }

    // `chainStartRoots` — every bound handle's `startNode`
    // (the node created at handle construction time). Populated
    // by `BaseHandle._registerHandleWithActiveFunction` for every
    // handle constructed inside the active math function.
    const chainStartRoots = new Set<MathExpressionNode>(fn.startNodes)

    // Drop any root that was also classified as transient — root
    // identity wins.
    for (const r of chainStartRoots) transients.delete(r)
    for (const r of inputRoots) transients.delete(r)

    const roots = new Set<MathExpressionNode>([...inputRoots, ...chainStartRoots])

    // -----------------------------------------------------------------------
    // Pass 2: collect updates chronologically.
    // -----------------------------------------------------------------------

    // `rootToId` — stable per-root handle IDs (`h_0`, `h_1`, ...).
    const rootToId = new Map<MathExpressionNode, string>()
    let handleCounter = 0
    // `chainState` — each root's latest seen chain state (used by
    // `statesBefore` snapshots and by `findReturnHandleName`).
    const chainState = new Map<MathExpressionNode, MathExpressionNode>()
    for (const r of roots) chainState.set(r, r)

    // Helper: walk backward via `operands[0]`/`inputs[0]` until we
    // hit a root, returning the root (or undefined if none reachable
    // — shouldn't happen for any chain-extension node given the root
    // classification above).
    function chainRootOf(node: MathExpressionNode): MathExpressionNode | undefined {
      let current: MathExpressionNode | undefined = node
      const seen = new Set<MathExpressionNode>()
      while (current && !seen.has(current)) {
        seen.add(current)
        if (roots.has(current)) return current
        const ast = current as {
          operands?: MathExpressionNode[]
          inputs?: MathExpressionNode[]
        }
        // A conditional that EXTENDS a chain continues it on its
        // `on_false` side — that is the chain's previous state. (A
        // conditional that IS a chain root is caught by the
        // `roots.has` check above.)
        const next: MathExpressionNode | undefined = ConditionalNode.is(current)
          ? current.onFalse
          : ast.operands?.[0] ?? ast.inputs?.[0]
        if (next === undefined) return undefined
        current = next
      }
      return undefined
    }

    // Stable handle IDs assigned in first-appearance order. Each
    // BinOp/Aggregate whose chain-rootable LHS / startNode reaches
    // a root gets that root registered here — without this pass the
    // chain's root wouldn't have an ID before the update-collection
    // pass below, and updates that share the same root would fight
    // for IDs.
    for (const node of fn.allNodes) {
      if (!MathExpressionNodeClass.is(node)) continue
      if (transients.has(node)) continue
      const ref = BinaryOpNode.is(node)
        ? node.operands[0]
        : AggregateNode.is(node)
          ? node.inputs[0]
          : undefined
      if (ref === undefined || !roots.has(ref)) continue
      const root = chainRootOf(ref)
      if (root && !rootToId.has(root)) {
        rootToId.set(root, `h_${handleCounter++}`)
      }
    }

    // Walk allNodes chronologically to collect updates. Each
    // non-transient BinOp / Aggregate that reaches a root is an
    // update; its `isFirst` flag distinguishes the FIRST op on its
    // handle's chain (full compile) from subsequent ops (incremental,
    // LHS substituted with a `minecraft:storage` read).
    const updates: ChainUpdate[] = []
    const firstPerRoot = new Set<MathExpressionNode>(roots)
    for (const node of fn.allNodes) {
      // An update that belongs to a BRANCH is not an update of the
      // straight-line flow: it only happens when the branch is taken,
      // and its value is compiled INTO the branch's provider (the
      // branch's `_.return(...)` captured the chain state as of the
      // branch). Emitting it as a command of its own would run it
      // unconditionally.
      if (node.owner !== undefined && node.owner !== fn) {
        continue
      }
      if (BinaryOpNode.is(node)) {
        if (transients.has(node)) continue
        const root = chainRootOf(node)
        if (!root) continue
        if (!rootToId.has(root)) {
          rootToId.set(root, `h_${handleCounter++}`)
        }
        const isFirst = firstPerRoot.has(root)
        firstPerRoot.delete(root)
        updates.push({
          handleName: rootToId.get(root)!,
          expression: node,
          statesBefore: new Map(chainState),
          isFirst,
        })
        chainState.set(root, node)
      } else if (AggregateNode.is(node)) {
        if (transients.has(node)) continue
        const root = chainRootOf(node.inputs[0])
        if (!root) continue
        if (!rootToId.has(root)) {
          rootToId.set(root, `h_${handleCounter++}`)
        }
        const isFirst = firstPerRoot.has(root)
        firstPerRoot.delete(root)
        updates.push({
          handleName: rootToId.get(root)!,
          expression: node,
          statesBefore: new Map(chainState),
          isFirst,
        })
        chainState.set(root, node)
      } else if (ConditionalNode.is(node)) {
        // A conditional expression is a chain HEAD: it is the start
        // node of the handle that wraps it, and its value replaces
        // the chain root's. So it is an update of its own chain —
        // without it, a returned conditional (a value with no
        // operation on top of it) would have no update to fold into
        // the result, and the block would produce nothing.
        if (transients.has(node)) continue
        const root = chainRootOf(node)
        if (!root) continue
        if (!rootToId.has(root)) {
          rootToId.set(root, `h_${handleCounter++}`)
        }
        const isFirst = firstPerRoot.has(root)
        firstPerRoot.delete(root)
        updates.push({
          handleName: rootToId.get(root)!,
          expression: node,
          statesBefore: new Map(chainState),
          isFirst,
        })
        chainState.set(root, node)
      } else if (RandomNode.is(node)) {
        // A random value is a leaf — it has no operands to walk back
        // through, so its own node is the chain root (it is the
        // startNode of the handle that wraps it).
        if (transients.has(node)) continue
        const root = chainRootOf(node)
        if (!root) continue
        if (!rootToId.has(root)) {
          rootToId.set(root, `h_${handleCounter++}`)
        }
        const isFirst = firstPerRoot.has(root)
        firstPerRoot.delete(root)
        updates.push({
          handleName: rootToId.get(root)!,
          expression: node,
          statesBefore: new Map(chainState),
          isFirst,
        })
        chainState.set(root, node)
      }
    }

    // Return handle resolution lives in `ReturnHandleAnalysis`
    // (split out so the chain analysis doesn't carry the
    // responsibility). The compiler reads both via
    // `fn.analyses.get(...)`.

    // When the constant folder reduces the entire chain to a
    // literal, the math function's return value is the literal
    // itself. `fn.constantResult` (set by `ConstantFoldingVisitor`
    // during its pass) carries it through so the chain analysis
    // sees a real operator-like entry to emit — otherwise
    // `updates` would be empty and the compiler would produce no
    // command at all.
    const constantResult = fn.constantResult
    if (constantResult && updates.length === 0) {
      updates.push({
        handleName: 'const_result',
        expression: constantResult,
        statesBefore: new Map(chainState),
        isFirst: true,
      })
      rootToId.set(constantResult, 'const_result')
    }

    return {
      inputRoots,
      chainStartRoots,
      transients,
      updates,
      rootToId,
    }
  }
}
