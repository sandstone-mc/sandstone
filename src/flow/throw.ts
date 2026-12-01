import type { JSONTextComponent, MultiplePlayersArgumentOf } from 'sandstone/arguments'
import type { SandstoneCore } from 'sandstone/core'
import { Node } from 'sandstone/core'
import type { DataPointClass, JSONTextComponentClass } from 'sandstone/variables'

export class ThrowNode extends Node {
  constructor(
    sandstoneCore: SandstoneCore,
    public fullError: JSONTextComponent,
    public broadcast: MultiplePlayersArgumentOf<false, any> | false | undefined,
    public dataPoint: DataPointClass | JSONTextComponentClass | false | undefined,
  ) {
    super(sandstoneCore)

    // Push into the current context so the visitor can find it later.
    const mcfunction = this.sandstoneCore.getCurrentMCFunctionOrThrow()
    mcfunction.appendNode(this)
  }

  getValue(): null {
    return null
  }
}