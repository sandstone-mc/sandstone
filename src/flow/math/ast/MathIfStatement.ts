import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { Float, Integer } from './handles'
import type { MathConditionNode } from './MathConditionNode'
import type { MathOutputsSchema } from '../../math/Math'
import {
  snapshotMathValue,
  MathElseNode,
  MathElseIfNode,
  MathFlowClauseNode,
  MathIfNode,
  MathReturnNode,
} from './nodes/control'
import { MathNode } from './MathNode'
import { validateReturnForActiveFunction } from './validateMathReturns'

export type MathReturnValue =
  | Float
  | Integer
  | Record<string, Float | Integer>

export class MathIfStatement<R extends MathOutputsSchema = MathOutputsSchema> {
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
    const elseIfNode = new MathElseIfNode(this.sandstoneCore, condition, callback)
    this.node.nextFlowNode = elseIfNode
    return new MathIfStatement<R>(
      this.sandstoneCore,
      condition,
      callback,
      elseIfNode,
    )
  }

  else(callback: () => void): MathElseStatement<R> {
    const elseNode = new MathElseNode(this.sandstoneCore, callback)
    this.node.nextFlowNode = elseNode
    return new MathElseStatement<R>(this.sandstoneCore, elseNode)
  }

  return<V extends MathReturnValue>(value: V): MathIfReturnStatement<R> {
    const snapshot = snapshotMathValue(value)
    validateReturnForActiveFunction(this.sandstoneCore, snapshot)
    const returnNode = MathNode.withFrame(
      this.node.bodyFrame,
      () => new MathReturnNode(this.sandstoneCore, snapshot),
    )
    this.node.append(returnNode)
    return new MathIfReturnStatement<R>(
      this.sandstoneCore,
      this.node,
      this.elseIf.bind(this),
      () => this.else(() => {}),
    )
  }

}

// TODO: you should be able to do `.else.return()`

export class MathElseStatement<R extends MathOutputsSchema = MathOutputsSchema> {
  constructor(
    protected sandstoneCore: SandstoneCore,
    protected node: MathElseNode,
  ) {}

  /**
   * @internal
   */
  getNode(): MathElseNode {
    return this.node
  }
}

export class MathIfReturnStatement<R extends MathOutputsSchema = MathOutputsSchema> {
  private elseIfFn: (condition: MathConditionNode, callback: () => void) => MathIfStatement<R>
  private elseFn: (callback: () => void) => MathElseStatement<R>

  constructor(
    protected sandstoneCore: SandstoneCore,
    protected node: MathFlowClauseNode,
    elseIfFn: (condition: MathConditionNode, callback: () => void) => MathIfStatement<R>,
    elseFn: (callback: () => void) => MathElseStatement<R>,
  ) {
    this.elseIfFn = elseIfFn
    this.elseFn = elseFn
  }

  elseIf(condition: MathConditionNode, callback: () => void): MathIfStatement<R> {
    return this.elseIfFn(condition, callback)
  }

  else(callback: () => void): MathElseStatement<R> {
    return this.elseFn(callback)
  }
}

export class MathIfReturnOnlyStatement {
  private _node?: MathIfNode

  constructor(
    protected sandstoneCore: SandstoneCore,
    protected condition: MathConditionNode,
  ) {}

  return<V extends MathReturnValue>(value: V): this {
    if (!this._node) {
      this._node = new MathIfNode(this.sandstoneCore, this.condition)
    }
    const snapshot = snapshotMathValue(value)
    validateReturnForActiveFunction(this.sandstoneCore, snapshot)
    const returnNode = MathNode.withFrame(
      this._node.bodyFrame,
      () => new MathReturnNode(this.sandstoneCore, snapshot),
    )
    this._node.append(returnNode)
    return this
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