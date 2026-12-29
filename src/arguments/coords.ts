import type { Macroable } from 'sandstone/core'
import type { AllowConst } from 'sandstone/utils'
import type { VectorClass } from 'sandstone/variables'

export type GlobalFloat<MACRO extends boolean = false> = Macroable<`${number}` | number, MACRO>
export type RelativeFloat<MACRO extends boolean = false> = Macroable<`~${number | ''}`, MACRO>
export type LocalFloat<MACRO extends boolean = false> = Macroable<`^${number | ''}`, MACRO>
export type GlobalOrRelativeFloat = GlobalFloat | RelativeFloat
export type GlobalOrRelativeOrLocalFloat = GlobalFloat | RelativeFloat | LocalFloat

type GlobalVec3<MACRO extends boolean = false> = Macroable<`${number} ${number} ${number}`, MACRO>

type GlobalOrRelativeVec3<MACRO extends boolean = false> =
  Macroable<`${number | RelativeFloat} ${number | RelativeFloat} ${number | RelativeFloat}`, MACRO>
type LocalVec3<MACRO extends boolean = false> = Macroable<`${LocalFloat} ${LocalFloat} ${LocalFloat}`, MACRO>

type GlobalOrRelativeVec2<MACRO extends boolean = false> =
  Macroable<`${GlobalOrRelativeFloat} ${GlobalOrRelativeFloat}`, MACRO>
type LocalVec2<MACRO extends boolean = false> = Macroable<`${LocalFloat} ${LocalFloat}`, MACRO>

type VectorArrayComponent<MACRO extends boolean = false> = Macroable<GlobalOrRelativeFloat | LocalFloat<MACRO> | number, MACRO>

export type GlobalCoordinates<MACRO extends boolean = false> =
  | AllowConst<[x: GlobalFloat<MACRO>, y: GlobalFloat<MACRO>, z: GlobalFloat<MACRO>]>
  | VectorClass<[GlobalFloat, GlobalFloat, GlobalFloat]>
  | GlobalVec3<MACRO>

export type Coordinates<MACRO extends boolean = false> =
  | AllowConst<[x: VectorArrayComponent<MACRO>, y: VectorArrayComponent<MACRO>, z: VectorArrayComponent<MACRO>]>
  | VectorClass<[GlobalOrRelativeOrLocalFloat, GlobalOrRelativeOrLocalFloat, GlobalOrRelativeOrLocalFloat]>
  | GlobalOrRelativeVec3<MACRO>
  | LocalVec3<MACRO>
export type Rotation<MACRO extends boolean = false> =
  | AllowConst<[
      horizontal: Macroable<GlobalOrRelativeFloat | number, MACRO>,
      vertical: Macroable<GlobalOrRelativeFloat | number, MACRO>,
    ]>
  | VectorClass<[GlobalOrRelativeFloat, GlobalOrRelativeFloat]>
  | GlobalOrRelativeVec2<MACRO>
export type ColumnCoordinates<MACRO extends boolean = false> =
  | AllowConst<[x: VectorArrayComponent<MACRO>, z: VectorArrayComponent<MACRO>]>
  | VectorClass<[GlobalOrRelativeOrLocalFloat, GlobalOrRelativeOrLocalFloat]>
  | GlobalOrRelativeVec2<MACRO>
  | LocalVec2<MACRO>
