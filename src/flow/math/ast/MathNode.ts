import * as util from 'util'
import type { SandstoneCore } from '../../../core/sandstoneCore'

export abstract class MathNode {
  parent?: MathNode

  internal?: boolean

  index?: number

  owner?: MathNode

  constructor(public sandstoneCore: SandstoneCore) {
    const stack = sandstoneCore.mathStack
    const top = stack[stack.length - 1]
    this.owner = top
    if (top) {
      top.createdNodeCount++
      const allNodes = top.allNodes
      if (allNodes) {
        const counters = top.perClassCounters
        if (counters) {
          const cls = this.constructor.name
          this.index = counters.get(cls) ?? 0
          counters.set(cls, this.index + 1)
        }
        allNodes.push(this)
      }
    }
  }

  type = this.constructor.name

  abstract getValue(): unknown

  get inspectClassName(): string {
    const ctor = this.constructor.name
    const coloredCtor = util.styleText('green', ctor)
    if (this.index === undefined) return coloredCtor
    const coloredIndex = util.styleText('green', String(this.index))
    return `${coloredCtor}<${coloredIndex}>`
  }

  [util.inspect.custom](_depth?: number, _options?: unknown): string {
    void _depth
    void _options
    return this.inspectClassName
  }

  getStructuralKey(): string {
    return this.constructor.name
  }
}