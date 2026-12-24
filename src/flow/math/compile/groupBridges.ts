import type { MathInvocationNode } from './MathInvocationNode'

export interface BridgeGroup {
  key: string
  bridges: MathInvocationNode[]
}

export function groupBridgesByInputShape(
  bridges: readonly MathInvocationNode[],
): BridgeGroup[] {
  const byKey = new Map<string, MathInvocationNode[]>()
  for (const bridge of bridges) {
    const key = bridge.inputShapeKey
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