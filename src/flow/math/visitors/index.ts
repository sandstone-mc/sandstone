import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathNode } from '../ast/MathNode'
import { AlgebraicSimplificationVisitor } from './algebraicSimplification'
import { ConstantFoldingVisitor } from './constantFolding'
import { FlattenExpressionChainVisitor } from './flattenExpressionChain'
import { MathAnalysisVisitor, MathVisitor } from './MathVisitor'
import { MathChainAnalysisVisitor } from './mathChainAnalysis'
import { MathLoopUnrollVisitor } from './mathLoopUnroll'
import { ChainReachabilityAnalysisVisitor } from './chainReachabilityAnalysis'
import { NumericCoalescingVisitor } from './numericCoalescing'
import { ReturnHandleVisitor } from './returnHandle'

export function defaultMathTransformVisitors(): MathVisitor[] {
  return [
    new MathLoopUnrollVisitor(),
    new FlattenExpressionChainVisitor(),
    new AlgebraicSimplificationVisitor(),
    new NumericCoalescingVisitor(),
    new ConstantFoldingVisitor(),
  ]
}

/**
 * The default ANALYSIS pipeline for math functions. Analyses
 * run AFTER the transforms (so they see the post-transform AST)
 * and store their outputs in `fn.analyses.get(key)`. The compiler
 * reads the entries it needs and ignores the rest.
 *
 * Each analysis is read-only — no AST mutation, no orphan
 * tracking. The pipeline runner invokes `onStart(fn)` →
 * `analyze(fn)` (result stored) → `onEnd(fn)` for every entry.
 */
export function defaultMathAnalyses(): MathAnalysisVisitor<unknown>[] {
  return [
    new MathChainAnalysisVisitor(),
    new ChainReachabilityAnalysisVisitor(),
    new ReturnHandleVisitor(),
  ]
}

export function runDefaultMathVisitors(fn: MathFunctionNode): void {
  // Transforms first. They mutate `fn.allNodes`, and analyses
  // below need to read the post-transform state.
  const transforms = defaultMathTransformVisitors()
  for (const visitor of transforms) {
    visitor.onStart(fn)
    visitor.run(fn)
    visitor.onEnd(fn)
  }

  // Collect absorbed nodes from every transform. The set-based
  // merge handles the case where two transforms each absorb a
  // different set of nodes from the same pass.
  const orphanSet = new Set<MathNode>()
  for (const visitor of transforms) {
    for (const orphan of visitor.orphans) {
      orphanSet.add(orphan)
    }
  }
  if (orphanSet.size > 0) {
    fn.allNodes = fn.allNodes.filter((n) => !orphanSet.has(n))
  }

  // Analyses second. Read-only, return values stored under `visitor.key`.
  for (const visitor of defaultMathAnalyses()) {
    visitor.onStart(fn)
    fn.analyses.set(visitor.key, visitor.analyze(fn))
    visitor.onEnd(fn)
  }
}

export {
  AlgebraicSimplificationVisitor,
  ChainReachabilityAnalysisVisitor,
  ConstantFoldingVisitor,
  FlattenExpressionChainVisitor,
  MathAnalysisVisitor,
  MathChainAnalysisVisitor,
  MathLoopUnrollVisitor,
  NumericCoalescingVisitor,
  ReturnHandleVisitor,
  MathVisitor,
}