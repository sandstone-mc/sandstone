import type { Coordinates, RootNBT, SymbolEntity } from 'sandstone/arguments'
import type { Macroable } from 'sandstone/core'
import { CommandNode } from 'sandstone/core/nodes'
import { NBT, nbtResolver } from 'sandstone/variables/nbt/NBTs'
import { coordinatesParser, toFixedVector } from 'sandstone/variables/parsers'
import { CommandArguments } from '../../helpers'
import type { Registry } from 'sandstone/arguments/generated/registry'
import { AllowConst } from 'sandstone/utils'

export class SummonCommandNode extends CommandNode {
  command = 'summon' as const
}

export class SummonCommand<MACRO extends boolean> extends CommandArguments {
  protected NodeType = SummonCommandNode

  /**
   * Summon an entity at the specified location.
   * 
   * Creates a new entity in the world with optional positioning and NBT data.
   * The entity will be created with default properties unless overridden by NBT.
   *
   * @param entity The entity type to summon. Must be a valid entity ID.
   *              Examples: 'minecraft:zombie', 'minecraft:cow', 'minecraft:armor_stand'
   *
   * @param pos Optional position where to summon the entity.
   *           Defaults to command execution location if not specified.
   *           Supports absolute, relative, and local coordinates.
   *
   * @param nbt Optional NBT data to configure the entity's properties.
   *           Controls attributes, equipment, behavior, appearance, and more.
   * 
   * @example
   * ```ts
   * // Basic entity summoning
   * summon('minecraft:cow')                    // At current location
   * summon('minecraft:zombie', abs(100, 64, 200)) // At specific coordinates
   * summon('minecraft:villager', ['~5', '~', '~']) // Relative position
   * 
   * // Custom boss mob
   * summon('minecraft:zombie', abs(0, 64, 0), {
   *   CustomName: '{"text": "Guardian", "color": "gold"}',
   *   Health: 50,
   *   Attributes: [
   *     {Name: 'generic.max_health', Base: 50},
   *     {Name: 'generic.attack_damage', Base: 10}
   *   ]
   * })
   * ```
   */
  summon<ENTITY extends Macroable<Registry['minecraft:entity_type'], MACRO>>(
    entity: ENTITY,
    pos?: Macroable<Coordinates<MACRO>, MACRO>,
    nbt?: Macroable<AllowConst<ENTITY extends keyof SymbolEntity ? NonNullable<SymbolEntity[ENTITY]> : RootNBT>, MACRO>,
  ) {
    const args: unknown[] = [entity]
    if (pos !== undefined) {
      args.push(toFixedVector(coordinatesParser(pos, this.sandstoneCore)))
    }
    if (nbt !== undefined) {
      args.push(nbtResolver(nbt as RootNBT))
    }
    return this.finalCommand(args)
  }
}
