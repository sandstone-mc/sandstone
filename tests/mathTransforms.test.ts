import { describe, expect, test } from 'bun:test'
import type { SandstoneCore } from '../src/core/sandstoneCore.ts'
import { MathFunctionNode } from '../src/flow/math/ast/MathFunctionNode.ts'
import type { MathNode } from '../src/flow/math/ast/MathNode.ts'
import { LiteralNode, LoopIteratorNode, ScoreboardRefNode, StorageRefNode } from '../src/flow/math/ast/nodes/leaves.ts'
import { AggregateNode, BinaryOpNode } from '../src/flow/math/ast/nodes/operators.ts'
import { ConversionNode } from '../src/flow/math/ast/nodes/conversion.ts'
import { MathReturnNode } from '../src/flow/math/ast/nodes/control.ts'
import { MathVisitor } from '../src/flow/math/visitors/MathVisitor.ts'
import { AlgebraicSimplificationVisitor } from '../src/flow/math/visitors/algebraicSimplification.ts'
import { ConstantFoldingVisitor } from '../src/flow/math/visitors/constantFolding.ts'
import { FlattenExpressionChainVisitor } from '../src/flow/math/visitors/flattenExpressionChain.ts'
import { NumericCoalescingVisitor } from '../src/flow/math/visitors/numericCoalescing.ts'

function makeFunction(): { fn: MathFunctionNode, core: SandstoneCore } {
  const core = { mathStack: [] } as unknown as SandstoneCore
  const fn = new MathFunctionNode(core, [], { kind: 'scalar', value: 'float' })
  return { fn, core }
}

describe('Math transform contract', () => {
  test('FlattenExpressionChainVisitor flattens nested same-op aggregates', () => {
    const { fn, core } = makeFunction()
    let outer!: AggregateNode
    fn.frame.run(() => {
      const inner = new AggregateNode(
        core,
        'add',
        [new LiteralNode(core, 1, 'float'), new LiteralNode(core, 2, 'float')],
        'float',
      )
      outer = new AggregateNode(
        core,
        'add',
        [inner, new LiteralNode(core, 3, 'float')],
        'float',
      )
    })

    new FlattenExpressionChainVisitor().run(fn)

    expect(outer.inputs).toHaveLength(3)
    expect(outer.inputs.map((n) => (LiteralNode.is(n) ? n.value : null))).toEqual([1, 2, 3])
    expect(fn.frame.trail).toContain(outer)
  })

  test('AlgebraicSimplificationVisitor rewrites a cancelled chain', () => {
    const { fn, core } = makeFunction()
    let binary!: BinaryOpNode
    fn.frame.run(() => {
      binary = new BinaryOpNode(
        core,
        'sub',
        [new LiteralNode(core, 5, 'float'), new LiteralNode(core, 5, 'float')],
        'float',
      )
    })

    new AlgebraicSimplificationVisitor().run(fn)

    const literal = fn.frame.trail.find(
      (n): n is LiteralNode => LiteralNode.is(n) && n.value === 0 && n.kind === 'float',
    )
    expect(literal).toBeDefined()
    expect(fn.frame.trail).not.toContain(binary)
  })

  test('NumericCoalescingVisitor bridges operands in place and maintains parents', () => {
    const { fn, core } = makeFunction()
    let binary!: BinaryOpNode
    let integer!: LiteralNode
    fn.frame.run(() => {
      integer = new LiteralNode(core, 2, 'integer')
      binary = new BinaryOpNode(
        core,
        'add',
        [new LiteralNode(core, 1.5, 'float'), integer],
        'float',
      )
    })

    new NumericCoalescingVisitor().run(fn)

    const [left, right] = binary.operands
    expect(left).not.toBeInstanceOf(ConversionNode)
    expect(right).toBeInstanceOf(ConversionNode)
    const conversion = right as ConversionNode
    expect(conversion.targetKind).toBe('float')
    expect(conversion.source).toBe(integer)
    expect(conversion.parent).toBe(binary)
    expect(integer.parent).toBe(conversion)
  })

  test('ConstantFoldingVisitor folds the returned expression and advances to the fold', () => {
    const { fn, core } = makeFunction()
    let ret!: MathReturnNode
    fn.frame.run(() => {
      const expr = new BinaryOpNode(
        core,
        'add',
        [new LiteralNode(core, 1, 'float'), new LiteralNode(core, 2, 'float')],
        'float',
      )
      ret = new MathReturnNode(core, expr)
      fn.append(ret)
    })

    new ConstantFoldingVisitor().run(fn)

    expect(ret.value).toBeInstanceOf(LiteralNode)
    expect((ret.value as LiteralNode).value).toBe(3)
    expect(fn.constantResult).toBe(ret.value)
  })

  test('ConstantFoldingVisitor rewires folded record fields', () => {
    const core = { mathStack: [] } as unknown as SandstoneCore
    const fn = new MathFunctionNode(core, [], {
      kind: 'record',
      fields: { a: 'float', b: 'float' },
    })
    let ret!: MathReturnNode
    let loop!: LoopIteratorNode
    fn.frame.run(() => {
      const sum = new BinaryOpNode(
        core,
        'add',
        [new LiteralNode(core, 1, 'float'), new LiteralNode(core, 2, 'float')],
        'float',
      )
      loop = new LoopIteratorNode(core, 'float')
      const identity = new BinaryOpNode(
        core,
        'mul',
        [loop, new LiteralNode(core, 1, 'float')],
        'float',
      )
      ret = new MathReturnNode(core, { a: sum, b: identity })
      fn.append(ret)
    })

    new ConstantFoldingVisitor().run(fn)

    const value = ret.value as Record<string, MathNode>
    expect(value.a).toBeInstanceOf(LiteralNode)
    expect((value.a as LiteralNode).value).toBe(3)
    expect(value.b).toBe(loop)
    expect(value.a.parent).toBe(ret)
    expect(value.b.parent).toBe(ret)
    expect(fn.recordConstantResult?.a).toBe(3)
    expect(fn.recordConstantResult?.b).toBeUndefined()
  })

  test('ConstantFoldingVisitor keeps node identity when folding a child in place', () => {
    const { fn, core } = makeFunction()
    let outer!: AggregateNode
    fn.frame.run(() => {
      const inner = new BinaryOpNode(
        core,
        'add',
        [new LiteralNode(core, 2, 'float'), new LiteralNode(core, 3, 'float')],
        'float',
      )
      outer = new AggregateNode(
        core,
        'add',
        [new LoopIteratorNode(core, 'float'), inner],
        'float',
      )
    })

    new ConstantFoldingVisitor().run(fn)

    expect(fn.frame.trail).toContain(outer)
    expect(outer.inputs).toHaveLength(2)
    const folded = outer.inputs[1]
    expect(folded).toBeInstanceOf(LiteralNode)
    expect((folded as LiteralNode).value).toBe(5)
    expect(folded.parent).toBe(outer)
  })

  test('visit() caches replacements across shared children', () => {
    const { fn, core } = makeFunction()
    let shared!: LiteralNode
    fn.frame.run(() => {
      shared = new LiteralNode(core, 1, 'float')
      new BinaryOpNode(core, 'add', [shared, new LiteralNode(core, 2, 'float')], 'float')
      new BinaryOpNode(core, 'add', [shared, new LiteralNode(core, 3, 'float')], 'float')
    })

    let visits = 0
    class ReplaceOneVisitor extends MathVisitor {
      visitLiteralNode(node: LiteralNode): MathNode {
        if (node.value !== 1) return node
        visits++
        return new LiteralNode(node.sandstoneCore, 9, 'float')
      }
    }

    new ReplaceOneVisitor().run(fn)

    expect(visits).toBe(1)
    const binaries = fn.frame.trail.filter(BinaryOpNode.is)
    expect(binaries).toHaveLength(2)
    const replacements = binaries.map((binary) => binary.operands[0])
    // The cache hands both parents the same replacement instance.
    expect(replacements[0]).toBe(replacements[1])
    expect(replacements[0]).toBeInstanceOf(LiteralNode)
    expect((replacements[0] as LiteralNode).value).toBe(9)
    expect(binaries).toContain(replacements[0].parent)
  })
})

describe('Math input shape keys', () => {
  const dp = (path: string) => ({
    currentTarget: 'ns:storage',
    path,
    type: 'storage' as const,
  })

  test('data-point inputs share a shape key regardless of address', () => {
    const core = { mathStack: [] } as unknown as SandstoneCore
    const a = new StorageRefNode(core, dp('a') as never, 'float')
    const b = new StorageRefNode(core, dp('b') as never, 'float')

    expect(a.getInputShapeKey()).toBe('storage:float')
    expect(b.getInputShapeKey()).toBe(a.getInputShapeKey())
  })

  test('data-point, score and literal inputs have distinct shape keys', () => {
    const core = { mathStack: [] } as unknown as SandstoneCore
    const storage = new StorageRefNode(core, dp('a') as never, 'float')
    const integerStorage = new StorageRefNode(core, dp('a') as never, 'integer')
    const score = new ScoreboardRefNode(core, {
      target: '@s',
      objective: 'obj',
    } as never, 'float')
    const literal = new LiteralNode(core, 1, 'float')
    const integerLiteral = new LiteralNode(core, 1, 'integer')

    expect(storage.getInputShapeKey()).toBe('storage:float')
    expect(integerStorage.getInputShapeKey()).toBe('storage:integer')
    expect(score.getInputShapeKey()).toBe('score:float')
    expect(literal.getInputShapeKey()).toBe('literal:float:1')
    expect(integerLiteral.getInputShapeKey()).toBe('literal:integer:1')
  })

  test('bound input nodes identify by slot, not by concrete address', () => {
    const core = { mathStack: [] } as unknown as SandstoneCore
    const first = new StorageRefNode(core, dp('a') as never, 'float')
    const second = new StorageRefNode(core, dp('b') as never, 'float')
    first.inputSlot = 0
    second.inputSlot = 0
    const otherSlot = new StorageRefNode(core, dp('c') as never, 'float')
    otherSlot.inputSlot = 1

    expect(first.getStructuralKey()).toBe(second.getStructuralKey())
    expect(first.getStructuralKey()).not.toBe(otherSlot.getStructuralKey())
  })
})

describe('MathVisitor lifecycle', () => {
  test('run() brackets execute() with onStart/onEnd', () => {
    const { fn } = makeFunction()
    const events: string[] = []
    class LifecycleVisitor extends MathVisitor {
      override onStart(): void {
        events.push('start')
      }

      protected override execute(): void {
        events.push('execute')
      }

      override onEnd(): void {
        events.push('end')
      }
    }

    new LifecycleVisitor().run(fn)
    expect(events).toEqual(['start', 'execute', 'end'])
  })

  test('onEnd still runs when execute() throws', () => {
    const { fn } = makeFunction()
    let ended = false
    class ThrowingVisitor extends MathVisitor {
      protected override execute(): void {
        throw new Error('boom')
      }

      override onEnd(): void {
        ended = true
      }
    }

    expect(() => new ThrowingVisitor().run(fn)).toThrow('boom')
    expect(ended).toBe(true)
  })
})
