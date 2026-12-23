import type { SandstoneCore } from 'sandstone/core/sandstoneCore'
import { SingleConditionNode } from '../condition'
import { NamespacedString } from 'sandstone/utils'

export class StopwatchConditionNode extends SingleConditionNode {
  constructor(
    sandstoneCore: SandstoneCore,
    private watch: NamespacedString,
    private seconds: string,
  ) {
    super(sandstoneCore)
  }

  getCondition() {
    return ['stopwatch', this.watch, this.seconds]
  }
}
