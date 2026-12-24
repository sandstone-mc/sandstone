import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MathFunctionOutputs } from './MathFunctionNode'
import type { MathOptions } from './MathFunction'
import { MathFunctionNode, assertValidOutputFieldNames } from './MathFunctionNode'
import { MathFrame } from './MathFrame'
import { MathExpressionNode } from './MathExpressionNode'
import type { MathKind } from './MathExpressionNode'
import { Float, Integer, _RawFloatHandle, _RawIntegerHandle } from './handles'
import { SandstoneMath } from '../Math'
import { computeInputShapeKey } from '../compile/groupBridges'
import type { MathInput } from '../input'

export function computeOutputsRecord<R>(outputs: R): MathFunctionOutputs {
  if (outputs === Float) {
    return { kind: 'scalar', value: 'float' }
  }
  if (outputs === Integer) {
    return { kind: 'scalar', value: 'integer' }
  }
  const fields: Record<string, MathKind> = {}
  for (const [k, v] of Object.entries(outputs as Record<string, typeof _RawFloatHandle | typeof _RawIntegerHandle>)) {
    fields[k] = v === _RawFloatHandle ? 'float' : 'integer'
  }
  return { kind: 'record', fields }
}

export class MathFunctionAstCache<P extends readonly MathInput[], R> {
  private readonly nodesByShape = new Map<string, MathFunctionNode>()
  private reportedInitialAst = false

  constructor(
    private readonly sandstoneCore: SandstoneCore,
    private readonly resourceKey: string,
    private readonly outputs: R,
    private readonly callback: (_math: SandstoneMath<unknown>, ...inputs: P) => void,
    private readonly options?: MathOptions,
  ) {}

  /**
   * Build (or fetch from cache) the AST for the given input shape. One AST per unique input shape.
   */
  buildAst(
    inputs: P,
    reboundStarts: Array<MathExpressionNode>,
    rootFrame?: MathFrame,
  ): MathFunctionNode {
    const shapeKey = computeInputShapeKey(reboundStarts)
    const cached = this.nodesByShape.get(shapeKey)
    if (cached) {
      rootFrame?.bind(cached)
      return cached
    }

    const node = new MathFunctionNode(
      this.sandstoneCore,
      reboundStarts,
      computeOutputsRecord(this.outputs),
      rootFrame,
    )
    node.resourceName = this.resourceKey
    node.options = this.options
    for (const startNode of reboundStarts) {
      node.frame.adoptFront(startNode)
    }
    try {
      const helper = new SandstoneMath<unknown>(this.sandstoneCore, this.options?.useVanillaTrig ?? false)
      this.callback(helper, ...inputs)
      if (!this.reportedInitialAst) {
        this.reportedInitialAst = true
        this.options?.onInitialAST?.(node)
      }
    } finally {
      node.dispose()
    }
    this.nodesByShape.set(shapeKey, node)
    return node
  }
}

export function validateMathOutputs(outputs: unknown): void {
  if (typeof outputs === 'object' && outputs !== null && Object.getPrototypeOf(outputs) === Object.prototype) {
    assertValidOutputFieldNames(Object.keys(outputs as Record<string, unknown>))
  }
}
