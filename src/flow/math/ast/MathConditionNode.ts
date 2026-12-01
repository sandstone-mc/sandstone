import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathNode } from './MathNode'

export abstract class MathConditionNode extends MathNode {
  constructor(sandstoneCore: SandstoneCore) {
    super(sandstoneCore)
  }

  /**
   * Structural dump. The lowering pass replaces this with the real
   * serialization (inline `LootCondition` JSON, or mcfunction-side setup).
   */
  abstract getValue(): unknown

  /**
   * @internal
   *
   * True iff this condition can be expressed as inline `LootCondition`
   * JSON in a `number_dispatcher.cases[].condition` slot. Used by
   * the compiler to pick the Inline strategy (vs Mixed/Full flow-style
   * mcfunction).
   *
   * Pure-comparison conditions (`ComparisonConditionNode`) and
   * combinators over inlineable children always return true.
   * `McfunctionCheckConditionNode` always returns false.
   */
  canInlineAsLootCondition(): boolean {
    return true
  }

  /**
   * @internal
   *
   * If this condition's truth value is statically determinable, return
   * it (`true` or `false`). Otherwise `undefined`.
   *
   * Used by DeadBranchVisitor to drop `_.if(false).return(...)` and
   * inline `_.if(true).return(...)`. Combinators over known values
   * (`and(true, false)` → `false`) can fold up the tree.
   */
  evaluateConstant(): boolean | undefined {
    return undefined
  }
}