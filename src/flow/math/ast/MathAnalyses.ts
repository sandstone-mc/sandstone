import type { MathExpressionNode } from './MathExpressionNode'
import type { MathLoopNode } from './nodes/control'
import type { MathChainAnalysis } from '../visitors/mathChainAnalysis'

export interface MathAnalyses {
  chain?: MathChainAnalysis
  chainReachability?: Map<MathExpressionNode, Set<MathExpressionNode>>
  returnHandle?: string | null
  loop?: { iterations: Map<MathLoopNode, number> }
}
