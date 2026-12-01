import type { MathNode } from '../ast/MathNode'
import { MathContainerNode } from '../ast/MathContainerNode'
import { MathExpressionNode } from '../ast/MathExpressionNode'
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

export abstract class MathVisitor {
  readonly orphans: MathNode[] = []

  /**
   * Called BEFORE `run(fn)`. Subclasses override for setup (e.g. build caches from `fn.allNodes`). Default: no-op.
   */
  onStart(_fn: MathFunctionNode): void {
  }

  /**
   * Called AFTER `run(fn)`. Subclasses override for cleanup. Default: no-op.
   */
  onEnd(_fn: MathFunctionNode): void {}

  /**
   * Run this visitor against a math function's audit trail. Walks
   * `fn.allNodes` (the chronological construction order — the only
   * place chain-state nodes actually live; the body's
   * `MathReturnNode` only references the FINAL state) and dispatches
   * each through `this.visit`. Override ONLY if your traversal
   * strategy differs (e.g. group by handle first).
   *
   * Subclasses don't override this; they override the per-type
   * `visitXxxNode` methods below to install their transformations.
   */
  run(fn: MathFunctionNode): void {
    for (const node of fn.allNodes) {
      this.visit(node)
    }
  }

  /**
   * Entry point: dispatch by concrete node type. Returns the
   * replacement node (same instance for pass-through).
   */
  visit(node: MathNode): MathNode {
    if (MathReturnNode.is(node)) return this.visitReturnNode(node)
    if (MathIfNode.is(node)) return this.visitIfNode(node)
    if (MathElseIfNode.is(node)) return this.visitElseIfNode(node)
    if (MathElseNode.is(node)) return this.visitElseNode(node)
    if (MathSwitchNode.is(node)) return this.visitSwitchNode(node)
    if (MathStaticCaseNode.is(node)) return this.visitCaseNode(node)
    if (MathConditionCaseNode.is(node)) return this.visitConditionCaseNode(node)
    if (MathDefaultCaseNode.is(node)) return this.visitDefaultCaseNode(node)
    if (MathLoopNode.is(node)) return this.visitLoopNode(node)
    if (LiteralNode.is(node)) return this.visitLiteralNode(node)
    if (LoopIteratorNode.is(node)) return this.visitLoopIteratorNode(node)
    if (CopyNode.is(node)) return this.visitCopyNode(node)
    if (StorageRefNode.is(node)) return this.visitStorageRefNode(node)
    if (ScoreboardRefNode.is(node)) return this.visitScoreboardRefNode(node)
    if (RandomNode.is(node)) return this.visitRandomNode(node)
    if (PickNode.is(node)) return this.visitPickNode(node)
    if (EnchantmentLevelNode.is(node)) return this.visitEnchantmentLevelNode(node)
    if (EnvironmentAttributeNode.is(node)) return this.visitEnvironmentAttributeNode(node)
    if (BinaryOpNode.is(node)) return this.visitBinaryOpNode(node)
    if (AggregateNode.is(node)) return this.visitAggregateNode(node)
    if (UnaryOpNode.is(node)) return this.visitUnaryOpNode(node)
    if (ConversionNode.is(node)) return this.visitConversionNode(node)
    if (ConditionalNode.is(node)) return this.visitConditionalNode(node)
    if (ComparisonConditionNode.is(node)) return this.visitComparisonConditionNode(node)
    if (AndConditionNode.is(node)) return this.visitAndConditionNode(node)
    if (OrConditionNode.is(node)) return this.visitOrConditionNode(node)
    if (NotConditionNode.is(node)) return this.visitNotConditionNode(node)
    if (PredicateRefConditionNode.is(node)) return this.visitPredicateRefConditionNode(node)
    if (McfunctionCheckConditionNode.is(node)) return this.visitMcfunctionCheckConditionNode(node)
    if (MathFunctionNode.is(node)) return this.visitMathFunctionNode(node)
    return node
  }

  /**
   * Default recursion into children. Replaces children in-place with
   * the result of `visit(child)` and returns the parent. Override to
   * change traversal order or skip subtrees.
   */
  genericVisit<N extends MathNode>(node: N): N {
    if (MathContainerNode.is(node)) {
      for (let i = 0; i < node.body.length; i++) {
        node.body[i] = this.visit(node.body[i])
      }
      return node
    }
    if (MathExpressionNode.is(node)) {
      // No body to recurse — leaf nodes (LiteralNode, StorageRefNode,
      // ScoreboardRefNode, etc.) return as-is. Operator
      // nodes recurse into operands via their own visit* override.
      return node
    }
    return node
  }

  visitIfNode(node: MathIfNode): MathNode {
    return this.genericVisit(node)
  }
  visitElseIfNode(node: MathElseIfNode): MathNode {
    return this.genericVisit(node)
  }
  visitElseNode(node: MathElseNode): MathNode {
    return this.genericVisit(node)
  }
  visitReturnNode(node: MathReturnNode): MathNode {
    return node
  }
  visitSwitchNode(node: MathSwitchNode): MathNode {
    return this.genericVisit(node)
  }
  visitCaseNode(node: MathStaticCaseNode): MathNode {
    return this.genericVisit(node)
  }
  visitConditionCaseNode(node: MathConditionCaseNode): MathNode {
    return this.genericVisit(node)
  }
  visitDefaultCaseNode(node: MathDefaultCaseNode): MathNode {
    return this.genericVisit(node)
  }
  visitLoopNode(node: MathLoopNode): MathNode {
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
    const oldSource = node.source
    const newSource = this.visit(oldSource)
    if (newSource === oldSource) return node
    void newSource
    // CopyNode.source is readonly — caller must allocate a new CopyNode
    // if a real replacement is needed. Default pass-through.
    return node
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
    const oldL = node.operands[0]
    const oldR = node.operands[1]
    const newL = this.visit(oldL) as MathExpressionNode
    const newR = this.visit(oldR) as MathExpressionNode
    if (newL === oldL && newR === oldR) return node
    return new BinaryOpNode(
      node.sandstoneCore,
      node.op,
      [newL, newR],
      node.kind,
    )
  }
  visitAggregateNode(node: AggregateNode): MathNode {
    const oldInputs = node.inputs
    const newInputs = oldInputs.map((i) => this.visit(i) as MathExpressionNode)
    if (newInputs.every((n, i) => n === oldInputs[i])) return node
    return new AggregateNode(node.sandstoneCore, node.op, newInputs, node.kind)
  }
  visitUnaryOpNode(node: UnaryOpNode): MathNode {
    const oldOperand = node.operand
    const newOperand = this.visit(oldOperand) as MathExpressionNode
    if (newOperand === oldOperand) return node
    return new UnaryOpNode(node.sandstoneCore, node.op, newOperand)
  }
  visitConversionNode(node: ConversionNode): MathNode {
    return node
  }
  visitConditionalNode(node: ConditionalNode): MathNode {
    const oldTrue = node.onTrue
    const oldFalse = node.onFalse
    const newTrue = this.visit(oldTrue) as MathExpressionNode
    const newFalse = this.visit(oldFalse) as MathExpressionNode
    if (newTrue === oldTrue && newFalse === oldFalse) return node
    return new ConditionalNode(node.sandstoneCore, node.condition, newTrue, newFalse, node.kind)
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

export abstract class MathAnalysisVisitor<TOutput> {
  abstract readonly key: string

  abstract analyze(fn: MathFunctionNode): TOutput

  /**
   * Called BEFORE `analyze(fn)`. Override for setup (e.g. build caches from `fn.allNodes`). Default: no-op.
   */
  onStart(_fn: MathFunctionNode): void {}

  /**
   * Called by the runner AFTER `analyze(fn)`. Override for cleanup. Default: no-op.
   */
  onEnd(_fn: MathFunctionNode): void {}
}