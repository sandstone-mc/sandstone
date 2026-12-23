import type {
  Coordinates,
  Registry,
} from 'sandstone/arguments'
import type { Macroable, StructureClass } from 'sandstone/core'
import { CommandNode } from 'sandstone/core/nodes'
import type { StructureMirror, StructureRotation } from 'sandstone/variables'
import { coordinatesParser, structureMirrorParser, structureRotationParser } from 'sandstone/variables/parsers'
import { CommandArguments } from '../../helpers'
import { validateIntegerRange } from '../../validators'

export class PlaceCommandNode extends CommandNode {
  command = 'place' as const
}

type MaxDepth = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20

export class PlaceCommand<MACRO extends boolean> extends CommandArguments {
  protected NodeType = PlaceCommandNode

  // TODO: When working on worldgen add Feature Class here
  /**
   * Attempts to place a worldgen feature.
   *
   * @param feature Specifies the configured feature to place.
   * @param pos Optional. Where the placement should be tried.
   */
  feature = (
    feature: Macroable<Registry['minecraft:worldgen/feature'], MACRO>,
    pos: Macroable<Coordinates<MACRO>, MACRO> = '~ ~ ~' as Coordinates<MACRO>,
  ) => this.finalCommand(['feature', feature, coordinatesParser(pos, this.sandstoneCore)])

  /**
   * Places from a pool with a jigsaw.
   *
   * @param pool Configured structure template pool.
   * @param target Jigsaw with the target name will be anchored to the `pos` or current location. If multiple jigsaws have this name a random one will be the anchor.
   * @param maxDepth Max depth of the jigsaw. Must be an integer between 1 & 20.
   * @param pos Optional. Where to place.
   */
  jigsaw = (
    pool: Macroable<Registry['minecraft:worldgen/template_pool'], MACRO>,
    target: Macroable<string, MACRO>,
    maxDepth: Macroable<MaxDepth, MACRO>,
    pos: Macroable<Coordinates<MACRO>, MACRO> = '~ ~ ~' as Coordinates<MACRO>,
  ) =>
    this.finalCommand([
      'jigsaw',
      pool,
      target,
      `${validateIntegerRange(maxDepth, 'Jigsaw max depth', 0, 7)}`,
      coordinatesParser(pos, this.sandstoneCore),
    ])

  /**
   * Places a configured structure feature. (not from `data/<namespace>/structures`, see [the wiki](https://minecraft.wiki/w/Custom_structure#Configured_Structure_Feature))
   *
   * @param configuredStructure The configured structure feature to place.
   * @param pos Optional. Where to place.
   */
  structure = (
    configuredStructure: Macroable<Registry['minecraft:worldgen/structure'], MACRO>,
    pos: Macroable<Coordinates<MACRO>, MACRO> = '~ ~ ~' as Coordinates<MACRO>,
  ) => this.finalCommand(['structure', configuredStructure, coordinatesParser(pos, this.sandstoneCore)])

  /**
   * Places a structure (from `data/<namespace>/structures`, just like a LOAD structure block).
   *
   * @param structure The structure to place.
   * @param pos Optional. Where to place.
   * @param rotation Optional. Rotation to apply to the structure.
   * @param mirror Optional. Mirroring to apply to the structure.
   * @param integrity Optional. How complete the structure will be. Must be a float between 1.0 & 0.0 (inclusive), if below 1 the structure will be randomly degraded.
   * @param seed Optional. Integer applied to the `integrity` random. Defaults to 0.
   * @param mode Optional. `'strict'` will prevent block updates from being issued. Defaults to issuing block states.
   */
  template = (
    structure: Macroable<Registry['minecraft:structure'], MACRO> | StructureClass,
    pos: Macroable<Coordinates<MACRO>, MACRO> = '~ ~ ~' as Coordinates<MACRO>,
    rotation?: Macroable<StructureRotation, MACRO>,
    mirror?: Macroable<StructureMirror, MACRO>,
    integrity = 1,
    seed = 0,
    mode?: 'strict',
  ) => {
    this.finalCommand([
      'template',
      `${structure}`,
      coordinatesParser(pos, this.sandstoneCore),
      structureRotationParser(rotation),
      structureMirrorParser(mirror),
      `${integrity}`,
      `${seed}`,
      ...(mode === undefined ? [] : [mode]),
    ])
  }
}
