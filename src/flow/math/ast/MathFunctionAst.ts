import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MathFunctionOutputs } from './MathFunctionNode'
import type { MathOptions } from './MathFunction'
import { MathFunctionNode, assertValidOutputFieldNames } from './MathFunctionNode'
import type { MathKind } from './MathExpressionNode'
import { Float, Integer, _RawFloatHandle, _RawIntegerHandle } from './handles'
import { ScoreboardRefNode, StorageRefNode } from './nodes/leaves'
import { SandstoneMath } from '../Math'
import type { MathInput, MathInputBinding } from '../input'
import { validateMathReturns } from './validateMathReturns'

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
   * Build (or fetch from cache) the AST for the given input binding. One AST
   * per unique input shape. On a cache hit the cached AST keeps its original
   * root frame and input nodes; the binding stays call-local.
   */
  buildAst(binding: MathInputBinding): MathFunctionNode {
    const cached = this.nodesByShape.get(binding.shapeKey)
    if (cached) return cached

    const node = new MathFunctionNode(
      this.sandstoneCore,
      binding.startNodes,
      computeOutputsRecord(this.outputs),
      binding.frame,
    )
    node.resourceName = this.resourceKey
    node.options = this.options
    for (const startNode of binding.startNodes) {
      node.frame.adoptFront(startNode)
    }
    try {
      const helper = new SandstoneMath<unknown>(this.sandstoneCore, this.options?.useVanillaTrig ?? false)
      this.callback(helper, ...(binding.handles as unknown as P))
      validateMathReturns(node)
      if (!this.reportedInitialAst) {
        this.reportedInitialAst = true
        this.options?.onInitialAST?.(node)
      }
    } finally {
      node.dispose()
    }
    this.nodesByShape.set(binding.shapeKey, node)
    return node
  }
}

/**
 * Point an AST's input nodes at the concrete storage/score addresses from a
 * call's binding. Used by `toProvider`, which compiles immediately and needs
 * the current call's addresses even when the AST was cached from an earlier
 * binding of the same shape.
 */
export function applyInputBinding(
  fn: MathFunctionNode,
  binding: MathInputBinding,
): void {
  binding.startNodes.forEach((source, i) => {
    const target = fn.inputs[i]
    if (StorageRefNode.is(target) && StorageRefNode.is(source)) {
      target.dataPoint = source.dataPoint
      return
    }
    if (ScoreboardRefNode.is(target) && ScoreboardRefNode.is(source)) {
      target.score = source.score
    }
  })
}

export function validateMathOutputs(outputs: unknown): void {
  if (typeof outputs === 'object' && outputs !== null && Object.getPrototypeOf(outputs) === Object.prototype) {
    assertValidOutputFieldNames(Object.keys(outputs as Record<string, unknown>))
  }
}
