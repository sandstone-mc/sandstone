import type { ColumnCoordinates } from 'sandstone/arguments'
import type { Macroable, SandstoneCore } from 'sandstone/core'
import { CommandNode } from 'sandstone/core/nodes'
import { columnParser, VectorClass } from 'sandstone/variables'
import { CommandArguments } from '../../helpers'

function validateNumberOfChunks(
  from_: ColumnCoordinates<boolean>,
  to_: ColumnCoordinates<boolean> | undefined,
  sandstoneCore: SandstoneCore
) {
  const from = columnParser(from_, sandstoneCore)
  const to = columnParser(to_, sandstoneCore)

  if (!to) {
    return { from }
  }

  if (!(from instanceof VectorClass && to instanceof VectorClass)) {
    return { from, to }
  }

  /*
   * Calculate before-hand the number of affected chunks, throw an error if it's greater than 256
   */

  const [fromX, fromZ] = from.components
  const [toX, toZ] = to.components

  const chunksX = Math.ceil((Math.abs(fromX - toX) + 1) / 16)
  const chunksZ = Math.ceil((Math.abs(fromZ - toZ) + 1) / 16)

  const affectedChunks = chunksX * chunksZ

  if (affectedChunks > 256) {
    throw new Error(
      `Impossible to forceload more than 256 chunks. From "${from}" to "${to}", at least ${affectedChunks} would be forceloaded.`,
    )
  }

  return { from, to }
}

export class ForceLoadCommandNode extends CommandNode {
  command = 'forceload' as const
}

export class ForceLoadCommand<MACRO extends boolean> extends CommandArguments {
  protected NodeType = ForceLoadCommandNode

  /**
   * Force chunks to stay loaded.
   *
   * @param from Starting chunk coordinates (x, z block positions).
   *            Examples: [0, 0], [100, -200], rel(0, 0)
   *
   * @param to Optional ending chunk coordinates for area selection.
   *          If not specified, only forces single chunk.
   *
   * @example
   * ```ts
   * forceload.add([0, 0])              // Force single chunk at origin
   * forceload.add([0, 0], [32, 32])    // Force 3x3 chunk area
   * forceload.add(rel(0, 0))           // Force current chunk
   * ```
   */
  add = (from: Macroable<ColumnCoordinates<MACRO>, MACRO>, to?: Macroable<ColumnCoordinates<MACRO>, MACRO>) => {
    const parsed = validateNumberOfChunks(from, to, this.sandstoneCore)

    return this.finalCommand(['add', parsed.from, parsed.to])
  }

  /**
   * Stop forcing chunks to stay loaded.
   *
   * @param from Starting chunk coordinates to unforce.
   * @param to Optional ending coordinates for area selection.
   *
   * @example
   * ```ts
   * forceload.remove([0, 0])           // Unforce single chunk
   * forceload.remove([0, 0], [32, 32]) // Unforce chunk area
   * ```
   */
  remove = (from: Macroable<ColumnCoordinates<MACRO>, MACRO>, to?: Macroable<ColumnCoordinates<MACRO>, MACRO>) => {
    const parsed = validateNumberOfChunks(from, to, this.sandstoneCore)

    return this.finalCommand(['remove', parsed.from, parsed.to])
  }

  /**
   * Stop forcing all chunks in current dimension.
   *
   * @example
   * ```ts
   * forceload.removeAll()    // Unforce all chunks
   * ```
   */
  removeAll = () => this.finalCommand(['remove', 'all'])

  /**
   * Check which chunks are force loaded.
   *
   * @param pos Optional chunk coordinates to check specifically.
   *           If not specified, lists all force loaded chunks.
   *
   * @example
   * ```ts
   * forceload.query()        // List all force loaded chunks
   * forceload.query([0, 0])  // Check if specific chunk is force loaded
   * ```
   */
  query = (pos?: Macroable<ColumnCoordinates<MACRO>, MACRO>) => this.finalCommand(['query', columnParser(pos, this.sandstoneCore)])
}
