import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { Float, Integer } from './handles'
import type { MathConditionNode } from './MathConditionNode'
import {
  MathStaticCaseNode,
  MathConditionCaseNode,
  MathDefaultCaseNode,
  MathSwitchNode,
} from './nodes/control'
import type { MathCaseValue } from './nodes/control'

export class MathSwitchStatement {
  private staticCases: MathStaticCaseNode[] = []

  private conditionCases: MathConditionCaseNode[] = []

  private defaultCase: MathDefaultCaseNode | undefined

  private built: MathSwitchNode | undefined

  constructor(
    protected sandstoneCore: SandstoneCore,
    readonly dispatchValue: Float | Integer,
  ) {}

  case(
    valueOrCallback:
      | MathCaseValue
      | ((v: Float | Integer) => MathConditionNode),
    callback: () => void,
  ): this {
    if (typeof valueOrCallback === 'function') {
      this.conditionCases.push(
        new MathConditionCaseNode(this.sandstoneCore, valueOrCallback, callback),
      )
    } else {
      this.staticCases.push(new MathStaticCaseNode(this.sandstoneCore, valueOrCallback, callback))
    }
    return this
  }

  default(callback: () => void): this {
    if (this.defaultCase) {
      throw new Error('Math switch: only one `default` branch allowed.')
    }
    this.defaultCase = new MathDefaultCaseNode(this.sandstoneCore, callback)
    return this
  }

  /** @internal */
  finalize(): MathSwitchNode {
    if (this.built) return this.built
    this.built = new MathSwitchNode(
      this.sandstoneCore,
      this.dispatchValue,
      this.staticCases,
      this.conditionCases,
      this.defaultCase,
    )
    return this.built
  }

  /** @internal */
  getNode(): MathSwitchNode {
    return this.finalize()
  }
}

export type MathSwitchCaseTuple = (
  | readonly ['case', MathCaseValue, () => void]
  | readonly ['case', (v: Float | Integer) => MathConditionNode, () => void]
  | readonly ['default', () => void]
)

export function executeMathSwitchTuple(
  sandstoneCore: SandstoneCore,
  dispatchValue: Float | Integer,
  cases: readonly MathSwitchCaseTuple[],
): MathSwitchStatement {
  const statement = new MathSwitchStatement(sandstoneCore, dispatchValue)
  for (const entry of cases) {
    if (entry[0] === 'default') {
      statement.default(entry[1])
      continue
    }
    const [, conditionOrValue, callback] = entry
    statement.case(conditionOrValue, callback)
  }
  return statement
}