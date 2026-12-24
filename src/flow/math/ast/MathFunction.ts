import type { SandstoneCore } from '../../../core/sandstoneCore'
import type { MCFunctionNode } from 'sandstone/core'
import type { FloatNumberProviderClass, IntegerNumberProviderClass } from 'sandstone/core'
import { Float, Integer } from './handles'
import { MathFrame } from './MathFrame'
import { MathNode } from './MathNode'
import type { MathFunctionNode } from './MathFunctionNode'
import { MathFunctionAstCache, validateMathOutputs } from './MathFunctionAst'
import { MathFunctionInvocationState, makeDeferredResult } from './MathFunctionInvocation'
import { toNumberProvider } from './MathFunctionProvider'
import { makeClassCallable } from '../../../utils'
import type { MakeInstanceCallable } from '../../../utils'
import type { NBTSerializable } from '../../../arguments'
import type {
  MathSchemaValue,
  MathInputs,
  ExpandInputs,
} from '../../math/Math'
import type { SandstoneMath } from '../../math/Math'
import { handleFromInput } from '../input'
import type { MathInput } from '../input'

export type MathOptions = {
  /**
   * Fires once, synchronously, for the math function's first constructed
   * `MathFunctionNode` AST (user callback returned), before the math stack is
   * popped. Later input shapes reuse the callback without re-firing. Use for
   * inspection / debug logging of the generated AST.
   */
  onInitialAST?: (ast: MathFunctionNode) => void
  /**
   * Use Minecraft's raw `sin`/`cos` number providers instead of the
   * discarded-angle-corrected lookup that `math.sine` / `math.cosine` use by
   * default.
   *
   * The built-ins read a 65536-entry lookup table and are off by up to ~`1e-4`.
   * The default corrects that with the discarded angle and reaches the float32
   * floor (~`5e-7`) for a handful more arithmetic ops, so this trades accuracy
   * for a slightly smaller provider tree.
   *
   * Defaults to `false` (corrected lookup).
   */
  useVanillaTrig?: boolean
}

class _RawMathFunction<P extends readonly MathInput[], R> {
  private readonly astCache: MathFunctionAstCache<P, R>
  private readonly invocations = new MathFunctionInvocationState()
  private _providerCount = 0
  private readonly _resourceKey: string

  constructor(
    public sandstoneCore: SandstoneCore,
    public outputs: R,
    public callback: (_math: SandstoneMath<unknown>, ...inputs: P) => void,
    public readonly options?: MathOptions,
  ) {
    this._resourceKey = String(this.sandstoneCore.mathInstanceCount++)
    validateMathOutputs(this.outputs)
    this.astCache = new MathFunctionAstCache(
      this.sandstoneCore,
      this._resourceKey,
      this.outputs,
      this.callback,
      this.options,
    )

    // funny typehack
    Object.defineProperty(this, 'toProvider', {
      value: (...args: ExpandInputs<P>) => this._toProvider(...args),
      enumerable: false,
      configurable: true,
      writable: false,
    })
  }

  __call__ = <T extends P>(...inputs: ExpandInputs<T>): MathSchemaValue<R> => {
    const inputFrame = new MathFrame(this.sandstoneCore, null)
    const rebound = MathNode.withFrame(
      inputFrame,
      () => inputs.map((i) => handleFromInput(this.sandstoneCore, i as MathInput)),
      { record: false },
    )
    const reboundStarts = rebound.map((h) => h.startNode)
    const node = this.astCache.buildAst(rebound as unknown as P, reboundStarts, inputFrame)
    const currentFn = this.sandstoneCore.currentMCFunction
    if (!currentFn) {
      throw new Error('_.Math(...)() must be called inside an MCFunction body')
    }
    const registration = this.invocations.register(
      this.sandstoneCore,
      node,
      rebound,
      reboundStarts,
      currentFn as MCFunctionNode,
    )
    currentFn.appendNode(registration.bridge)
    return makeDeferredResult<R>(
      this.sandstoneCore,
      this.outputs,
      node,
      registration.callIdx,
      registration.useCallNamespace,
      registration.bridge,
    )
  }

  private _toProvider(...args: ExpandInputs<P>): FloatNumberProviderClass | IntegerNumberProviderClass {
    return toNumberProvider(
      this.sandstoneCore,
      this._resourceKey,
      this._providerCount++,
      this.outputs,
      args,
      (rebound, reboundStarts, rootFrame) =>
        this.astCache.buildAst(rebound as P, reboundStarts, rootFrame),
    )
  }
}

export const MathFunction = makeClassCallable(_RawMathFunction)

type SingletonProviderMethod<P extends MathInputs, R> = R extends
  | Float
  | typeof Float
  | Integer
  | typeof Integer
  ? {
    toProvider: (
      ...args: ExpandInputs<P>
    ) => R extends Float | typeof Float
      ? FloatNumberProviderClass
      : IntegerNumberProviderClass
  }
  : unknown

export type MathFunction<P extends MathInputs, R> =
  MakeInstanceCallable<_RawMathFunction<P, R>> & NBTSerializable & SingletonProviderMethod<P, R>
