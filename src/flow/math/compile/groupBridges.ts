import type { MathExpressionNode } from '../ast/MathExpressionNode'
import { LiteralNode } from '../ast/nodes/leaves'
import { ScoreboardRefNode, StorageRefNode } from '../ast/nodes/leaves'
import type { Score } from '../../../variables/Score'
import type { DataPointClass } from '../../../variables/Data'
import type { MathInvocationNode } from './MathInvocationNode'

export type InputShape =
  | { kind: 'storage'; dp: DataPointClass }
  | { kind: 'score'; score: Score }
  | { kind: 'literal'; value: number; mathKind: 'float' | 'integer' }
  | { kind: 'complex'; node: MathExpressionNode }

export function computeInputShape(input: MathExpressionNode): InputShape {
  if (StorageRefNode.is(input)) {
    return { kind: 'storage', dp: input.dataPoint }
  }
  if (ScoreboardRefNode.is(input)) {
    return { kind: 'score', score: input.score }
  }
  if (LiteralNode.is(input)) {
    return { kind: 'literal', value: input.value, mathKind: input.kind }
  }
  return { kind: 'complex', node: input }
}

export function computeInputShapeKey(inputs: readonly MathExpressionNode[]): string {
  return inputs
    .map((input) => {
      const shape = computeInputShape(input)
      // TODO: Can this just use getStructuralKey for all of these?
      switch (shape.kind) {
        case 'storage':
          return `storage:${shape.dp.currentTarget as string}:${String(shape.dp.path)}`
        case 'score':
          return `score:${String(shape.score.target)}:${String(shape.score.objective)}`
        case 'literal':
          return `literal:${shape.mathKind}:${shape.value}`
        case 'complex':
          return `complex:${shape.node.getStructuralKey()}`
      }
    })
    .join('|')
}

export interface BridgeGroup {
  key: string
  bridges: MathInvocationNode[]
}

export function groupBridgesByInputShape(
  bridges: readonly MathInvocationNode[],
): BridgeGroup[] {
  const byKey = new Map<string, MathInvocationNode[]>()
  for (const bridge of bridges) {
    const key = computeInputShapeKey(bridge.reboundInputs)
    let bucket = byKey.get(key)
    if (!bucket) {
      bucket = []
      byKey.set(key, bucket)
    }
    bucket.push(bridge)
  }
  const groups: BridgeGroup[] = []
  for (const [key, bucket] of byKey) {
    groups.push({ key, bridges: bucket })
  }
  return groups
}