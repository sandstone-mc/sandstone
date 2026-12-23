import * as util from 'util'

import type { MCFunctionNode, SandstoneCore } from '../core'
import { ContainerNode } from '../core'
import type { Node } from '../core/nodes'
import type { SandstoneCommands, ExecuteCommandNode } from 'sandstone/commands'
import { FinalCommandOutput, ReturnCommandNode, ReturnRunCommandNode } from 'sandstone/commands'
import { makeCallable } from 'sandstone/utils'
import { formatDebugString } from '../utils'
import type { ConditionNode } from './conditions'
import { conditionToNode, NO_CALLBACK_SENTINEL, type Condition } from './Flow'
import { TestMCFunctionNode } from 'sandstone/test'

export abstract class FlowClauseNode extends ContainerNode {
  /** MCFunction whose context stack `enterSingleCommand` pushed onto. */
  private singleCommandFunction: TestMCFunctionNode | MCFunctionNode | null = null

  /** Context depth to pop back to once a command lands in the body. */
  private singleCommandDepth = 0

  /**
   * Whether this node already sits in a parent body. `IfNode` built without a
   * callback is not committed by its constructor, so the first
   * `enterSingleCommand` has to add it; re-entering must not add it twice.
   */
  protected addedToBody = false

  /**
   * True when the user committed any form of `return` (`return` /
   * `return N` / `return fail` / `return run …`) into this clause's body.
   * Used by `IfElseTransformationVisitor` to keep the resulting execute
   * inline in the parent MCFunction rather than extracting it to a child.
   * A child MCFunction's return only escapes the child, but the user's
   * `return` must escape the parent.
   *
   * @internal
   */
  bareReturn: boolean = false

  /**
   * Push this node onto `parentMCFunction`'s context stack so the next
   * committed command lands in `this.body`. `append` pops it back off.
   *
   * @internal
   */
  enterSingleCommand = (parentMCFunction: TestMCFunctionNode | MCFunctionNode) => {
    if (this.singleCommandFunction) {
      // Context is already open from a previous property access.
      return
    }

    this.singleCommandFunction = parentMCFunction
    this.singleCommandDepth = parentMCFunction.contextStack.length
    parentMCFunction.enterContext(this, !this.addedToBody)
    this.addedToBody = true
  }

  append = (...nodes: Node[]) => {
    this.body.push(...nodes)

    const parentMCFunction = this.singleCommandFunction
    if (parentMCFunction) {
      this.singleCommandFunction = null

      // Pop the whole way back rather than a single level: a sleep (or any
      // other await) inside the command enters its own context without
      // balancing it, which would otherwise leave `this` on the stack.
      parentMCFunction.popToDepth(this.singleCommandDepth)
    }

    return (nodes.length === 1 ? nodes[0] : nodes) as any
  }
}

export class IfNode extends FlowClauseNode {
  nextFlowNode?: IfNode | ElseNode

  _isElseIf = false

  parentMCFunction: MCFunctionNode | TestMCFunctionNode

  /** Optional callback name override (e.g., 'loop' for loop transformations) */
  givenCallbackName?: string

  /**
   * Optional path override for child MCFunctions, captured from `_.path(...)`.
   *
   * @internal
   */
  childPath?: string

  /** Set by IfElseTransformationVisitor to the resulting ExecuteCommandNode */
  resultingExecuteNode?: ExecuteCommandNode

  constructor(
    sandstoneCore: SandstoneCore,
    public condition: ConditionNode,
    public callback?: () => void,
    parentMCFunction?: TestMCFunctionNode | MCFunctionNode,
  ) {
    super(sandstoneCore)

    this.parentMCFunction = parentMCFunction ?? sandstoneCore.getCurrentMCFunctionOrThrow()
    this.childPath = sandstoneCore.childPath

    if (callback === NO_CALLBACK_SENTINEL) {
      this.parentMCFunction.appendNode(this)
      this.addedToBody = true
      return
    }

    if (callback) {
      this.parentMCFunction.balanceContext(this, callback)
      this.addedToBody = true

      if (
        this.body.length === 1
        && (this.body[0] instanceof ReturnCommandNode || this.body[0] instanceof ReturnRunCommandNode)
      ) {
        throw new Error(
          `Flow anti-pattern detected. Did you mean \`_.if(cond).return()\`, `
          + `\`\.return.run.<cmd>\`, or \`_.if(cond).run.returnCmd()\`? MC return inside a Flow callback `
          + `is only allowed to interrupt flow inside of the callback's context, not the host context.`,
        )
      }

      if (this.body.length === 0) {
        throw new Error(
          `Flow clause body is empty. Add at least one command to it (or remove the branch).`,
        )
      }
    }
  }

  getValue = () => {
    throw new Error('Minecraft does not support if statements. This must be postprocessed.')
  };

  [util.inspect.custom](depth: number, options: any) {
    const indent = options.indent || ''
    const currentFormatting = formatDebugString(
      this.constructor.name,
      {
        condition: this.condition,
        isElseIf: this._isElseIf,
      },
      this.body,
      indent,
    )

    if (!this.nextFlowNode) {
      return currentFormatting
    }

    const nextFormatting = util.inspect(this.nextFlowNode, options)

    return `${currentFormatting}\n${indent}${nextFormatting}`
  }
}

type RunProxy = SandstoneCommands<false>

/**
 * A `run` proxy that also accepts a callback, mirroring `returnCmd.run(callback)`
 * and `_.return.run(callback)`.
 */
type ReturnRunProxy = SandstoneCommands<false> & ((callback: () => void) => FinalCommandOutput)

type ElseReturnInterface = {
  readonly run: ReturnRunProxy
  fail: () => FinalCommandOutput
} & ((value?: number) => ElseReturnInterface)

type ElseProxy = {
  readonly run: SandstoneCommands<false>
  readonly return: ElseReturnInterface
} & ((callback: () => void) => any)

type IfReturnInterface<R extends boolean> = R extends true
  ? {
      readonly run: ReturnRunProxy
      fail: () => FinalCommandOutput
      elseIf: IfStatement<R>['elseIf']
      else: ElseProxy
    } & ((
      value?: number,
    ) => {
      elseIf: IfStatement<R>['elseIf']
      else: ElseProxy
    })
  : never

export class IfStatement<R extends boolean = true> {
  protected node: IfNode

  constructor(
    protected sandstoneCore: SandstoneCore,
    protected condition: ConditionNode,
    protected callback: () => void,
  ) {
    this.node = new IfNode(sandstoneCore, condition, callback)
  }

  get run(): R extends true ? RunProxy : never {
    return this._buildRun(this.node, this.node.parentMCFunction) as R extends true ? RunProxy : never
  }

  get else(): R extends false ? ElseProxy : never {
    return this._buildElse() as unknown as R extends false ? ElseProxy : never
  }

  elseIf(
    condition: Condition,
    callback: () => void,
  ): R extends false ? IfStatement<false> : never
  elseIf(condition: Condition): R extends false ? IfStatement<true> : never
  elseIf(
    condition: Condition,
    callback?: () => void,
  ): IfStatement<boolean> {
    const cb = callback ?? NO_CALLBACK_SENTINEL
    const statement = new IfStatement<boolean>(
      this.sandstoneCore,
      conditionToNode(condition),
      cb,
    )
    this.node.nextFlowNode = statement.getNode()
    statement.node._isElseIf = true
    statement.node.childPath = statement.node.childPath ?? this.node.childPath

    return statement as IfStatement<boolean>
  }

  get return(): IfReturnInterface<R> {
    const sandstoneCore = this.sandstoneCore
    const ifNode = this.node
    const parentMCFunction = ifNode.parentMCFunction

    const elseIf = this.elseIf.bind(this)
    const elseProxyGetter = (): ElseProxy => this.else

    /**
     * Opens a `return run` node inside the clause's body, and returns it.
     *
     * The node is committed to the clause. The caller decides how the command
     * body is attached: a single command goes through the context stack, while
     * a callback goes through `balanceContext`.
     */
    const openReturnRun = (isSingleExecute: boolean) => {
      ifNode.enterSingleCommand(parentMCFunction)

      const returnRun = new ReturnRunCommandNode(
        sandstoneCore.pack,
        false,
        ['run'],
        { isSingleExecute, isFlowControl: true },
      )
      ifNode.append(returnRun)
      ifNode.bareReturn = true

      return returnRun
    }

    const runProxy = new Proxy(sandstoneCore.pack.commands, {
      get: (target, p, receiver) => {
        if (typeof p === 'symbol' || !(p in target)) {
          return Reflect.get(target, p, receiver)
        }

        const returnRun = openReturnRun(true)
        parentMCFunction.contextStack.push(returnRun)

        return (target as any)[p]
      },
    }) as SandstoneCommands<false>

    const result = makeCallable(
      {
        run: makeCallable(
          runProxy,
          (callback: () => void) => {
            const returnRun = openReturnRun(false)
            parentMCFunction.balanceContext(returnRun, callback, false)
            return new FinalCommandOutput(returnRun)
          },
          true,
        ) as ReturnRunProxy,
        fail: () => {
          ifNode.enterSingleCommand(parentMCFunction)
          const returnCmdNode = new ReturnCommandNode(sandstoneCore.pack, ['fail'])
          returnCmdNode.commit()
          ifNode.bareReturn = true
          return new FinalCommandOutput(returnCmdNode)
        },
        elseIf,
      },
      ((value?: number) => {
        ifNode.enterSingleCommand(parentMCFunction)
        const returnCmdNode = new ReturnCommandNode(sandstoneCore.pack, [value ?? 0])
        returnCmdNode.commit()
        ifNode.bareReturn = true
        return {
          elseIf,
          get else() {
            return elseProxyGetter()
          },
        }
      }),
    ) as IfReturnInterface<R>
    // Attach `else` lazily so reading `.return.else` builds the ElseProxy on demand rather than eagerly.
    Object.defineProperty(result, 'else', {
      get: () => elseProxyGetter(),
      enumerable: true,
      configurable: true,
    })
    return result
  }

  private _buildRun(
    clauseNode: FlowClauseNode,
    parentMCFunction: TestMCFunctionNode | MCFunctionNode,
  ): RunProxy {
    const commandsSource = this.sandstoneCore.pack.commands as SandstoneCommands<false>

    const commands = new Proxy(commandsSource, {
      get: (target, p, receiver) => {
        if (typeof p === 'symbol' || !(p in target)) {
          return Reflect.get(target, p, receiver)
        }

        clauseNode.enterSingleCommand(parentMCFunction)

        return (target as any)[p]
      },
    }) as SandstoneCommands<false>

    return commands as RunProxy
  }

  private _buildElse(): ElseProxy {
    const sandstoneCore = this.sandstoneCore
    const parentMCFunction = this.node.parentMCFunction

    const elseNode = new ElseNode(sandstoneCore, () => {})
    this.node.nextFlowNode = elseNode

    const commandsSource = sandstoneCore.pack.commands as SandstoneCommands<false>

    const commands = new Proxy(commandsSource, {
      get: (target, p, receiver) => {
        if (p === 'run') return commands

        if (typeof p === 'symbol' || !(p in target)) {
          return Reflect.get(target, p, receiver)
        }

        elseNode.enterSingleCommand(parentMCFunction)

        return (target as any)[p]
      },
    }) as SandstoneCommands<false>

    const returnRunProxy = new Proxy(commandsSource, {
      get: (target, p, receiver) => {
        if (typeof p === 'symbol' || !(p in target)) {
          return Reflect.get(target, p, receiver)
        }

        elseNode.enterSingleCommand(parentMCFunction)

        const returnRun = new ReturnRunCommandNode(
          sandstoneCore.pack,
          false,
          ['run'],
          { isSingleExecute: true, isFlowControl: true },
        )
        elseNode.append(returnRun)
        elseNode.bareReturn = true
        parentMCFunction.contextStack.push(returnRun)

        return (target as any)[p]
      },
    }) as SandstoneCommands<false>

    const failFn = (): FinalCommandOutput => {
      elseNode.enterSingleCommand(parentMCFunction)
      const returnCmdNode = new ReturnCommandNode(sandstoneCore.pack, ['fail'])
      returnCmdNode.commit()
      elseNode.bareReturn = true
      return new FinalCommandOutput(returnCmdNode)
    }

    const returnInterface = makeCallable(
      {
        run: makeCallable(
          returnRunProxy,
          (callback: () => void) => {
            elseNode.enterSingleCommand(parentMCFunction)

            const returnRun = new ReturnRunCommandNode(
              sandstoneCore.pack,
              false,
              ['run'],
              { isSingleExecute: false, isFlowControl: true },
            )
            elseNode.append(returnRun)
            elseNode.bareReturn = true
            parentMCFunction.balanceContext(returnRun, callback, false)

            return new FinalCommandOutput(returnRun)
          },
          true,
        ) as ReturnRunProxy,
        fail: failFn,
      },
      ((value?: number): any => {
        elseNode.enterSingleCommand(parentMCFunction)
        const returnCmdNode = new ReturnCommandNode(sandstoneCore.pack, [value ?? 0])
        returnCmdNode.commit()
        elseNode.bareReturn = true
        return returnInterface
      }),
    ) as ElseReturnInterface

    return makeCallable(
      { run: commands, return: returnInterface },
      (callback: () => void): FinalCommandOutput => {
        parentMCFunction.balanceContext(elseNode, callback)
        if (
          elseNode.body.length === 1
          && (elseNode.body[0] instanceof ReturnCommandNode || elseNode.body[0] instanceof ReturnRunCommandNode)
        ) {
          throw new Error(
            `Flow anti-pattern detected. Did you mean \`_.if(cond, cb1).else.return()\`, `
            + `\`\.else.return.run.<cmd>\`, or \`_.if(cond, cb1).else.run.returnCmd()\`? MC return inside a Flow callback `
            + `is only allowed to interrupt flow inside of the callback's context, not the host context.`,
          )
        }
        return new FinalCommandOutput(elseNode as any)
      },
      true,
    ) as unknown as ElseProxy
  }

  protected getNode = () => this.node
}

export class ElseNode extends FlowClauseNode {
  constructor(sandstoneCore: SandstoneCore, callback: () => void) {
    super(sandstoneCore)

    const currentNode = this.sandstoneCore.getCurrentMCFunctionOrThrow()
    currentNode.balanceContext(this, callback)
    this.addedToBody = true
  }

  /** @internal */
  getValue = () => null
}

export class ElseStatement {
  protected node: ElseNode

  constructor(
    protected sandstoneCore: SandstoneCore,
    protected callback: () => void,
  ) {
    // Generate the body of the If node.
    this.node = new ElseNode(sandstoneCore, callback)
  }

  /** @internal */
  getNode = () => this.node
}
