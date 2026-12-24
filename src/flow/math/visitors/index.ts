import type { MathFunctionNode } from '../ast/MathFunctionNode'
import type { MathAnalyses } from '../ast/MathAnalyses'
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
 * and store their typed outputs on `fn.analyses`. The compiler
 * reads the entries it needs and ignores the rest.
 *
 * Each analysis is read-only.
 */
export function defaultMathAnalyses(): MathAnalysisVisitor<keyof MathAnalyses, unknown>[] {
  return [
    new MathChainAnalysisVisitor(),
    new ChainReachabilityAnalysisVisitor(),
    new ReturnHandleVisitor(),
  ]
}

export function runDefaultMathVisitors(fn: MathFunctionNode): void {
  if (fn.isPrepared) return
  // Transforms first. They reconcile their own trail changes, and analyses
  // below need to read the post-transform state.
  for (const visitor of defaultMathTransformVisitors()) {
    visitor.run(fn)
  }

  // Analyses second. Read-only, return values stored under `visitor.key`.
  for (const visitor of defaultMathAnalyses()) {
    visitor.run(fn)
  }
  fn.isPrepared = true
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
