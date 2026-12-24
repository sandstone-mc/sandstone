import type { SandstoneCore } from '../../../../core/sandstoneCore'
import * as util from 'util'
import type { BaseHandle, Float, Integer } from '../handles'
import {
  formatMath,
  formatMathLeaf,
  getIndent,
  MATH_NODE_DEFAULT_DEPTH,
} from '../inspectHelpers'
import type { MathExpressionNode } from '../MathExpressionNode'
import { MathConditionNode } from '../MathConditionNode'
import { MathConditionContainerNode } from '../MathConditionContainerNode'
import type { MathNode } from '../MathNode'
import { LiteralNode } from './leaves'
import { isNBTNumericOperand, nbtOperandToLiteral } from './leaves'
import type { NBTNumericOperand } from './leaves'
import type { NamespacedString, PredicateClass } from 'sandstone'

export type ComparisonOp = '==' | '!=' | '<' | '<=' | '>' | '>='

/**
 * Always lowers to an inline `float_value_check`/`integer_value_check` `LootCondition`
 */
export class ComparisonConditionNode extends MathConditionNode {
  static is(node: unknown): node is ComparisonConditionNode {
    return node instanceof ComparisonConditionNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly op: ComparisonOp,
    public left: MathExpressionNode,
    public right: MathExpressionNode,
  ) {
    super(sandstoneCore)
    this.adoptChildren([left, right])
  }

  override children(): MathNode[] {
    return [this.left, this.right]
  }

  override rebuild(children: readonly MathNode[]): ComparisonConditionNode {
    return new ComparisonConditionNode(
      this.sandstoneCore,
      this.op,
      children[0] as MathExpressionNode,
      children[1] as MathExpressionNode,
    )
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.left = children[0] as MathExpressionNode
    this.right = children[1] as MathExpressionNode
    this.adoptChildren(children)
    return this
  }

  /** @internal */
  getStructuralKey(): string {
    return `Comparison:${this.op}:${this.left.getStructuralKey()}:${this.right.getStructuralKey()}`
  }

  /** @internal */
  canInlineAsLootCondition(): boolean {
    return true
  }

  /** @internal */
  evaluateConstant(): boolean | undefined {
    const l = this.left.evaluateAsConstant()
    const r = this.right.evaluateAsConstant()
    if (l === undefined || r === undefined) return undefined
    switch (this.op) {
      case '==': return l === r
      case '!=': return l !== r
      case '<': return l < r
      case '<=': return l <= r
      case '>': return l > r
      case '>=': return l >= r
      default: return undefined
    }
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(
      this.inspectClassName,
      `op=${JSON.stringify(this.op)}`,
      [this.left, this.right],
      depth,
      getIndent(options),
    this
    )
  }
}

/**
 * Always lowers to inline `{"condition":"minecraft:all_of","terms":[...]}`
 */
export class AndConditionNode extends MathConditionContainerNode {
  static is(node: unknown): node is AndConditionNode {
    return node instanceof AndConditionNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    conditions: MathConditionNode[],
  ) {
    super(sandstoneCore)
    this._body = conditions
    this.adoptChildren(conditions)
  }

  override rebuild(children: readonly MathNode[]): AndConditionNode {
    return new AndConditionNode(this.sandstoneCore, children as MathConditionNode[])
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this._body = children as MathConditionNode[]
    this.adoptChildren(this._body)
    return this
  }

  /** @internal */
  getStructuralKey(): string {
    return `And:${this.body.map((c) => c.getStructuralKey()).join('|')}`
  }

  /** @internal */
  canInlineAsLootCondition(): boolean {
    return this.body.every((c) => c.canInlineAsLootCondition())
  }

  /** @internal */
  evaluateConstant(): boolean | undefined {
    let sawUnknown = false
    for (const c of this.body) {
      const v = c.evaluateConstant()
      if (v === undefined) { sawUnknown = true; continue }
      if (v === false) return false
    }
    if (sawUnknown) return undefined
    return true
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this.body, depth, getIndent(options), this)
  }
}

/**
 * Always lowers to inline `{"condition":"minecraft:any_of","terms":[...]}`
 */
export class OrConditionNode extends MathConditionContainerNode {
  static is(node: unknown): node is OrConditionNode {
    return node instanceof OrConditionNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    conditions: MathConditionNode[],
  ) {
    super(sandstoneCore)
    this._body = conditions
    this.adoptChildren(conditions)
  }

  override rebuild(children: readonly MathNode[]): OrConditionNode {
    return new OrConditionNode(this.sandstoneCore, children as MathConditionNode[])
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this._body = children as MathConditionNode[]
    this.adoptChildren(this._body)
    return this
  }

  /** @internal */
  getStructuralKey(): string {
    return `Or:${this.body.map((c) => c.getStructuralKey()).join('|')}`
  }

  /** @internal */
  canInlineAsLootCondition(): boolean {
    return this.body.every((c) => c.canInlineAsLootCondition())
  }

  /** @internal */
  evaluateConstant(): boolean | undefined {
    let sawUnknown = false
    for (const c of this.body) {
      const v = c.evaluateConstant()
      if (v === undefined) { sawUnknown = true; continue }
      if (v === true) return true
    }
    if (sawUnknown) return undefined
    return false
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, this.body, depth, getIndent(options), this)
  }
}

/**
 * Always lowers to inline `{"condition":"minecraft:inverted","term":<inner>}`
 */
export class NotConditionNode extends MathConditionNode {
  static is(node: unknown): node is NotConditionNode {
    return node instanceof NotConditionNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    public condition: MathConditionNode,
  ) {
    super(sandstoneCore)
    this.adoptChildren([condition])
  }

  override children(): MathNode[] {
    return [this.condition]
  }

  override rebuild(children: readonly MathNode[]): NotConditionNode {
    return new NotConditionNode(this.sandstoneCore, children[0] as MathConditionNode)
  }

  override replaceChildren(children: readonly MathNode[]): this {
    this.condition = children[0] as MathConditionNode
    this.adoptChildren([this.condition])
    return this
  }

  /** @internal */
  getStructuralKey(): string {
    return `Not:${this.condition.getStructuralKey()}`
  }

  /** @internal */
  canInlineAsLootCondition(): boolean {
    return this.condition.canInlineAsLootCondition()
  }

  /** @internal */
  evaluateConstant(): boolean | undefined {
    const v = this.condition.evaluateConstant()
    if (v === undefined) return undefined
    return !v
  }

  [util.inspect.custom](depth: number = MATH_NODE_DEFAULT_DEPTH, options?: unknown): string {
    return formatMath(this.inspectClassName, undefined, [this.condition], depth, getIndent(options), this)
  }
}

/**
 * Reference to an existing Predicate resource built outside the Math DSL
 */
export class PredicateRefConditionNode extends MathConditionNode {
  /** Type guard. */
  static is(node: unknown): node is PredicateRefConditionNode {
    return node instanceof PredicateRefConditionNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly predicate: NamespacedString | PredicateClass,
  ) {
    super(sandstoneCore)
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [['predicate', '<PredicateClass>']], getIndent(options), this)
  }
}

/**
 * Condition that requires an mcfunction to evaluate, that must set 
 * a known flag storage path to 1 (true) or 0 (false) before returning.
 *
 * Lowering:
 *   - Generates a child MCFunction named after the Math DSL call site
 *     that runs the callback and writes the flag.
 *   - Emits a Predicate resource that reads the flag path via `storage` predicate.
 *
 * For use only when no pure-predicate form exists.
 */
export class McfunctionCheckConditionNode extends MathConditionNode {
  static is(node: unknown): node is McfunctionCheckConditionNode {
    return node instanceof McfunctionCheckConditionNode
  }

  constructor(
    sandstoneCore: SandstoneCore,
    readonly callback: () => void,
    readonly flagStoragePath: string = '__sandstone:math_flag',
  ) {
    super(sandstoneCore)
    this.callback()
  }

  [util.inspect.custom](_depth?: number, options?: unknown): string {
    return formatMathLeaf(this.inspectClassName, [['flagStoragePath', this.flagStoragePath]], getIndent(options), this)
  }
}

export function compare(
  core: SandstoneCore,
  op: ComparisonOp,
  left: BaseHandle,
  right: Float | Integer | number | NBTNumericOperand,
): ComparisonConditionNode {
  const leftNode = left.node
  let rightNode: MathExpressionNode
  if (typeof right === 'number') {
    rightNode = new LiteralNode(core, right, left.kind)
    rightNode.internal = true
  } else if (isNBTNumericOperand(right)) {
    rightNode = nbtOperandToLiteral(core, right)
    rightNode.internal = true
  } else {
    rightNode = right.node
  }
  return new ComparisonConditionNode(core, op, leftNode, rightNode)
}

export function andOf(
  core: SandstoneCore,
  conditions: MathConditionNode[],
): AndConditionNode {
  return new AndConditionNode(core, conditions)
}

export function orOf(
  core: SandstoneCore,
  conditions: MathConditionNode[],
): OrConditionNode {
  return new OrConditionNode(core, conditions)
}

export function notOf(
  core: SandstoneCore,
  condition: MathConditionNode,
): NotConditionNode {
  return new NotConditionNode(core, condition)
}