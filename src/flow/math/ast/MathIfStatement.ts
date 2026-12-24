import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { Float, Integer } from './handles'
import type { MathConditionNode } from './MathConditionNode'
import type { MathOutputsSchema } from '../../math/Math'
import type { MathSchemaValue } from '../../math/schema'
import {
  snapshotMathValue,
  MathElseNode,
  MathElseIfNode,
  MathFlowClauseNode,
  MathIfNode,
  MathReturnNode,
  type MathReturnSnapshot,
} from './nodes/control'
import { MathNode } from './MathNode'
import { validateReturnForActiveFunction } from './validateMathReturns'

export type MathReturnValue =
  | Float
  | Integer
  | Record<string, Float | Integer>

export type MathElseCallable<R = MathOutputsSchema> = {
  (callback: () => void): MathElseStatement<R>
  return(value: MathSchemaValue<R>): MathElseStatement<R>
}

function snapshotReturn<R>(
  sandstoneCore: SandstoneCore,
  value: MathSchemaValue<R>,
): MathReturnSnapshot {
  const snapshot = snapshotMathValue(value as MathReturnValue)
  validateReturnForActiveFunction(sandstoneCore, snapshot)
  return snapshot
}

function appendReturn(
  sandstoneCore: SandstoneCore,
  clause: MathFlowClauseNode,
  snapshot: MathReturnSnapshot,
): void {
  const returnNode = MathNode.withFrame(
    clause.bodyFrame,
    () => new MathReturnNode(sandstoneCore, snapshot),
  )
  clause.append(returnNode)
}

function addElse<R>(
  sandstoneCore: SandstoneCore,
  parent: MathFlowClauseNode,
  callback: () => void,
  value?: MathSchemaValue<R>,
): MathElseStatement<R> {
  const snapshot = value === undefined ? undefined : snapshotReturn<R>(sandstoneCore, value)
  const elseNode = new MathElseNode(sandstoneCore, callback)
  if (snapshot !== undefined) appendReturn(sandstoneCore, elseNode, snapshot)
  parent.nextFlowNode = elseNode
  return new MathElseStatement<R>(sandstoneCore, elseNode)
}

function createElse<R>(
  sandstoneCore: SandstoneCore,
  parent: MathFlowClauseNode,
): MathElseCallable<R> {
  const callable = ((callback: () => void): MathElseStatement<R> =>
    addElse<R>(sandstoneCore, parent, callback)) as MathElseCallable<R>
  callable.return = (value) => addElse<R>(sandstoneCore, parent, () => {}, value)
  return callable
}

function addElseIf<R>(
  sandstoneCore: SandstoneCore,
  parent: MathFlowClauseNode,
  condition: MathConditionNode,
  callback: () => void,
): MathIfStatement<R> {
  const elseIfNode = new MathElseIfNode(sandstoneCore, condition, callback)
  parent.nextFlowNode = elseIfNode
  return new MathIfStatement<R>(sandstoneCore, condition, callback, elseIfNode)
}

export class MathIfStatement<R = MathOutputsSchema> {
  protected _node?: MathFlowClauseNode

  constructor(
    protected sandstoneCore: SandstoneCore,
    protected condition: MathConditionNode,
    protected callback?: () => void,
    protected adoptedNode?: MathFlowClauseNode,
  ) {
    if (adoptedNode) {
      this._node = adoptedNode
      return
    }
    if (this.callback) {
      this._node = new MathIfNode(this.sandstoneCore, this.condition, this.callback)
    }
  }

  protected get node(): MathFlowClauseNode {
    if (!this._node) {
      this._node = new MathIfNode(this.sandstoneCore, this.condition, this.callback)
    }
    return this._node
  }

  elseIf(condition: MathConditionNode, callback: () => void): MathIfStatement<R> {
    return addElseIf<R>(this.sandstoneCore, this.node, condition, callback)
  }

  get else(): MathElseCallable<R> {
    return createElse<R>(this.sandstoneCore, this.node)
  }

  return(value: MathSchemaValue<R>): MathIfReturnStatement<R> {
    appendReturn(this.sandstoneCore, this.node, snapshotReturn<R>(this.sandstoneCore, value))
    return new MathIfReturnStatement<R>(this.sandstoneCore, this.node)
  }
}

export class MathElseStatement<R = MathOutputsSchema> {
  constructor(
    protected sandstoneCore: SandstoneCore,
    protected node: MathElseNode,
  ) {}

  return(value: MathSchemaValue<R>): this {
    appendReturn(this.sandstoneCore, this.node, snapshotReturn<R>(this.sandstoneCore, value))
    return this
  }

  /**
   * @internal
   */
  getNode(): MathElseNode {
    return this.node
  }
}

export class MathIfReturnStatement<R = MathOutputsSchema> {
  constructor(
    protected sandstoneCore: SandstoneCore,
    protected node: MathFlowClauseNode,
  ) {}

  elseIf(condition: MathConditionNode, callback: () => void): MathIfStatement<R> {
    return addElseIf<R>(this.sandstoneCore, this.node, condition, callback)
  }

  get else(): MathElseCallable<R> {
    return createElse<R>(this.sandstoneCore, this.node)
  }
}

export class MathIfReturnOnlyStatement<R = MathOutputsSchema> {
  private _node?: MathIfNode

  constructor(
    protected sandstoneCore: SandstoneCore,
    protected condition: MathConditionNode,
  ) {}

  return(value: MathSchemaValue<R>): this {
    const node = this.getNode()
    appendReturn(this.sandstoneCore, node, snapshotReturn<R>(this.sandstoneCore, value))
    return this
  }

  get else(): MathElseCallable<R> {
    return createElse<R>(this.sandstoneCore, this.getNode())
  }

  /**
   * @internal
   */
  getNode(): MathIfNode {
    if (!this._node) {
      this._node = new MathIfNode(this.sandstoneCore, this.condition)
    }
    return this._node
  }
}
