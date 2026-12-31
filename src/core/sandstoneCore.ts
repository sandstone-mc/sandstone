/* eslint-disable operator-linebreak */

import path from 'path'
import { EncodingOption } from 'fs'
import fs from 'fs/promises'
import crypto from 'crypto'
import { isBinaryFileSync } from 'isbinaryfile'
import { getSandstoneContext, hasContext } from 'sandstone/context'
import type { SandstonePack } from 'sandstone/pack'
import { defaultVisitors, inlineDefaultVisitors } from '../pack/pack'
import { InitObjectivesVisitor } from '../pack/visitors/initObjectivesVisitor'
import { InitConstantsVisitor } from '../pack/visitors/initConstantsVisitor'
import { AwaitBodyVisitor } from '../pack/visitors/addAwaitBodyToMCFunctions'
import { ThrowInlineVisitor } from '../pack/visitors/throwInlineVisitor'
import { ThrowPropagationVisitor } from '../pack/visitors/throwPropagationVisitor'
import { MCMetaCache } from './mcmeta'
import type { AwaitNode, MacroContext, Node } from './nodes'
import type { WithClass } from '../flow/macro'
import type { _RawMCFunctionClass, MCFunctionClass, MCFunctionNode } from './resources/datapack/mcfunction'
import type { TagClass, TagValuesJSON } from './resources/datapack/tag'
import type { SoundsIndexClass } from './resources/resourcepack/sound'
import type { TextureMeta } from './resources/resourcepack/texture'
import { BinaryResource, JsonResource, type ResourceClass, ResourceNodesMap, TextResource } from './resources/resource'
import type { GenericCoreVisitor } from './visitors'
import { REGISTRIES, RESOURCE_PATHS, TextureType } from 'sandstone/arguments'
import { BINARY_EXTENSIONS_SET, BinaryExtension, Set, SetType } from '../utils'
import { JsonSymbolResource } from 'sandstone/arguments/generated/_json/dispatcher'
import type { MathFrame } from '../flow/math/ast/MathFrame'
import type { MathFunctionNode } from '../flow/math/ast/MathFunctionNode'
import { _RawTestMCFunctionClass } from 'sandstone/test'
import { TestMCFunctionClass, TestMCFunctionNode } from 'sandstone/test/mcfunction'

/**
 * After `getExistingResource` resolves a resource's bytes, thread them back
 * onto the resource so the caller can mutate and re-save without an extra
 * read step. Value shape matches the resource's sink:
 *
 * - binary → `buffer` field (`TextureClass`, `SoundEvent`, `StructureClass`, …)
 * - raw string → `texts` field (`PlainTextClass`)
 * - parsed JSON → `json` field, or the first public `*JSON` field if `json`
 *   isn't declared (`lootTableJSON`, `advancementJSON`, `damageTypeJSON`, …)
 *
 * `value` may arrive pre-parsed from `getVanillaResource`; in that case the
 * JSON parse is skipped. Returns silently if the value doesn't fit the sink
 * (the caller can still use the returned value directly).
 */
function assignToResource(resource: ResourceClass, value: ArrayBuffer | Buffer | string | object): void {
  const target = resource as unknown as Record<string, unknown>

  if ('buffer' in resource) {
    if (value instanceof ArrayBuffer || Buffer.isBuffer(value)) target.buffer = value
    return
  }

  if (typeof value === 'string' && 'texts' in resource) {
    target.texts = value
    return
  }

  const parsed = typeof value === 'string' ? JSON.parse(value) : value

  if ('json' in resource) {
    target.json = parsed
    return
  }

  const jsonField = Object.keys(resource).find((k) => k.endsWith('JSON') && !k.startsWith('_'))
  if (jsonField) target[jsonField] = parsed
}

export const BinaryResourceTypesSet = new Set(['font/otf', 'font/ttf', 'font/unihex', 'sound', 'structure', 'texture'] as const)

export type BinaryResourceTypes = SetType<typeof BinaryResourceTypesSet>

export type JsonResourceTypes = Exclude<({
  [K in keyof typeof RESOURCE_PATHS]: typeof RESOURCE_PATHS[K]['ext'] extends '.json' ? K : never
}[keyof typeof RESOURCE_PATHS]), 'tag'>

const TextEncodersSet = new Set(['ascii', 'utf8', 'utf-8', 'utf16le', 'utf-16le'] as const) 

export class SandstoneCore {
  /**
   * Coalesce any of `Promise<Blob | ArrayBuffer | Buffer> | Blob | ArrayBuffer | Buffer` into another shape.
   */
  Binary = {
    /** Resolve any binary blob into an `ArrayBuffer`. */
    async asArrayBuffer(
      input: Promise<Blob | ArrayBuffer | Buffer> | Blob | ArrayBuffer | Buffer,
    ): Promise<ArrayBuffer> {
      const value = await input
      if (value instanceof ArrayBuffer) return value
      if (value instanceof Blob) return await value.arrayBuffer()
      return new Uint8Array(value).buffer
    },

    /** Resolve any binary blob into a Node `Buffer`. */
    async asLegacyBuffer(
      input: Promise<Blob | ArrayBuffer | Buffer> | Blob | ArrayBuffer | Buffer,
    ): Promise<Buffer> {
      const value = await input
      if (Buffer.isBuffer(value)) return value
      if (value instanceof ArrayBuffer) return Buffer.from(value)
      return Buffer.from(await value.arrayBuffer())
    },

    /** Resolve any binary blob into a `Blob`. */
    async asBlob(
      input: Promise<Blob | ArrayBuffer | Buffer> | Blob | ArrayBuffer | Buffer,
    ): Promise<Blob> {
      const value = await input
      if (value instanceof Blob) return value
      if (value instanceof ArrayBuffer) return new Blob([value])
      return new Blob([new Uint8Array(value).buffer])
    },
  }

  /** All Resources */
  resourceNodes: ResourceNodesMap

  mcfunctionStack: (MCFunctionNode | TestMCFunctionNode)[]

  /** Math DSL frame stack */
  mathStack: MathFrame[] = []

  /**
   * Math functions compiled during this save pass. Each
   * `MathFunction.__call__` registers its `MathFunctionNode` here so a
   * future visitor pipeline (or debug introspection) can iterate the
   * set without scanning MCFunction bodies.
   */
  mathFunctions: Set<MathFunctionNode> = new Set()

  mathInstanceCount = 0

  awaitNodes: Set<AwaitNode>

  /** All `_.with(env, ...)` instances. Lets visitors iterate WithClasses
   * directly instead of scanning every MCFunction body. */
  withNodes: Set<WithClass>

  currentNode: MacroContext | undefined = undefined

  markMacroUsed = (macro: string) => {
    this.currentNode?.macrosUsed.add(macro)
  }

  /**
   * Path override for child MCFunctions created inside a `_.path(...)` scope.
   *
   * @internal
   */
  childPath: string | undefined

  /**
   * @internal
   */
  commandSerializationDepth = 0

  /**
   * When `true`, every MCFunction created during this compile opts into
   * the inline flow transform visitors (`InlineIfElse-`,
   * `InlineOr-`, `InlineSwitchTransformationVisitor`) instead of letting
   * the main visitors extract helper MCFunctions + `return run` chains.
   *
   * Set by `SandstonePack.compile({ inline: true })` for the duration
   * of one compile (so `sand run --ts` can produce a single self-contained
   * mcfunction). `MCFunctionNode` reads this in its constructor and
   * copies the value onto itself; visitors then read the per-node flag.
   */
  useInlineTransforms = false

  /**
   * @internal
   */
  macroAlreadyUsed = false

  _mcMetaCache: MCMetaCache | undefined | false = false

  /** Cache of auto-generated function tags, keyed by tag name. Cleared on reset. */
  functionTags: Map<string, TagClass<'function'>> = new Map()

  /** Cache of auto-generated sounds.json definitions, keyed by namespace. Cleared on reset. */
  sounds: Map<string, SoundsIndexClass> = new Map()

  /** Cache of auto-generated polling trigger check functions, keyed by polling interval. Cleared on reset. */
  checkTriggers: Record<number, MCFunctionClass<undefined, undefined>> = {}

  /**
   * Whether `TestMCFunctionClass` instances should be added to
   * `resourceNodes` and generated. Reads `SandstoneContext.enableTests`;
   * defaults to `false` when no context has been set.
   *
   * When `false`, `Test.create(...)` calls produce no files and their
   * callbacks never run.
   *
   * @see SandstoneContext.enableTests
   */
  get testsEnabled(): boolean {
    return hasContext() ? (getSandstoneContext().enableTests ?? false) : false
  }

  constructor(public pack: SandstonePack) {
    this.resourceNodes = new ResourceNodesMap()
    this.mcfunctionStack = []
    this.awaitNodes = new Set()
    this.withNodes = new Set()
    this.functionTags = new Map()
    this.sounds = new Map()
    this.checkTriggers = {}

    // ESM is funny

    for (const method of Object.getOwnPropertyNames(Object.getPrototypeOf(this))) {
      /* @ts-ignore */
      if (method !== 'constructor' && typeof this[method] === 'function' && typeof this[method].bind === 'function') {
        /* @ts-ignore */
        this[method] = this[method].bind(this)
      }
    }
  }

  reset = () => {
    this.resourceNodes.clear()
    this.mcfunctionStack = []
    this.mathStack = []
    this.mathFunctions.clear()
    this.mathInstanceCount = 0
    this.awaitNodes.clear()
    this.withNodes.clear()
    this.currentNode = undefined
    this.childPath = undefined
    this.commandSerializationDepth = 0
    this.macroAlreadyUsed = false
    this._mcMetaCache = undefined
    this.functionTags.clear()
    this.sounds.clear()
    this.checkTriggers = {}
  }

  /**
   * The current MCFunction.
   */
  get currentMCFunction(): TestMCFunctionNode | MCFunctionNode | undefined {
    return this.mcfunctionStack[this.mcfunctionStack.length - 1]
  }

  getCurrentMCFunctionOrThrow = () => {
    const { currentMCFunction } = this

    if (!currentMCFunction) {
      throw new Error('This operation is invalid when outside a MCFunction.')
    }

    return currentMCFunction
  }

  /**
   * Typed accessor for the current MCFunction's resource. Throws if the
   * resource is a test MCFunction (which doesn't carry the runtime fields
   * like `asyncContext` that real MCFunctions do); otherwise returns the
   * resource typed as `MCFunctionClass` so shared fields are accessible.
   *
   * Use this wherever `currentMCFunction.resource` is read at a site that
   * requires real-MCFunction semantics.
   */
  mcfunctionOrThrow<MCF extends MCFunctionClass<any, any> | TestMCFunctionClass | undefined>(resource: MCF): MCF extends undefined ? undefined : MCFunctionClass<any, any> {
    if (resource instanceof _RawTestMCFunctionClass) {
      throw new Error('This operation is invalid inside a test MCFunction.')
    }

    return resource as never
  }

  /**
   * Typed accessor for the current MCFunction's node. Throws if the node
   * belongs to a test MCFunction (which has a different `resource` type
   * and a subset of MCFunction semantics); otherwise returns the node
   * typed as `MCFunctionNode`.
   *
   * Use this wherever `currentMCFunction` is passed to a site that
   * requires real-MCFunction semantics.
   */
  mcfunctionNodeOrThrow<MCFN extends MCFunctionNode | TestMCFunctionNode | undefined>(node: MCFN): MCFN extends undefined ? undefined : MCFunctionNode {
    if (node instanceof TestMCFunctionNode) {
      throw new Error('This operation is invalid inside a test MCFunction.')
    }

    return node as never
  }

  /** See `MCFunctionNode.balanceContext`. */
  balanceContext: MCFunctionNode['balanceContext'] = (...args) =>
    this.getCurrentMCFunctionOrThrow().balanceContext(...args)

  /**
   * Create a new MCFunction with the given name, and switch the currently active MCFunction to it.
   * @param mcfunction The MCFunction to switch to.
   * @return The newly created and active MCFunction.
   */
  enterMCFunction = (mcfunction: _RawTestMCFunctionClass | TestMCFunctionClass | _RawMCFunctionClass<any, any> | MCFunctionClass<any, any>): MCFunctionNode | TestMCFunctionNode => {
    /*
     * We cannot simply call mcfunction.node, because .node is protected to avoid polluting the autocompleted API.
     * However, TypeScript gives us a backdoor using this dynamic call, in a fully type-safe way.
     */
    // eslint-disable-next-line prefer-destructuring, dot-notation
    const node = mcfunction.node
    this.mcfunctionStack.push(node)
    return node
  }

  /**
   * Leave the current MCFunction, and return to the previous one.
   * @return The previously active MCFunction.
   */
  exitMCFunction = () => this.mcfunctionStack.pop()

  get mcMetaCache() {
    if (this._mcMetaCache === false) {
      this._mcMetaCache = undefined

      return undefined as unknown as MCMetaCache
    }
    this._mcMetaCache ??= new MCMetaCache()
    return this._mcMetaCache as MCMetaCache
  }

  async getExistingResource(relativePath: `${string}.${BinaryExtension}`): Promise<ArrayBuffer | Buffer>

  async getExistingResource(relativePath: `${string}.${'json' | 'mcmeta'}`): Promise<unknown>

  async getExistingResource(
    relativePath: string & {},
    encoding?: 'ascii' | 'utf8' | 'utf-8' | 'utf16le' | 'utf-16le'
  ): Promise<string>

  async getExistingResource(
    relativePath: string & {},
    encoding: false | NonNullable<Exclude<EncodingOption, 'ascii' | 'utf8' | 'utf-8' | 'utf16le' | 'utf-16le'>>
  ): Promise<ArrayBuffer | Buffer>

  async getExistingResource<Resource extends JsonResource>(resource: Resource): Promise<JsonResource['json']>

  async getExistingResource(resource: TextResource): Promise<string>

  async getExistingResource(resource: BinaryResource): Promise<ArrayBuffer | Buffer>

  async getExistingResource(resource: ResourceClass): Promise<ArrayBuffer | Buffer | string | unknown>

  async getExistingResource(
    pathOrResource: string | ResourceClass,
    encoding: false | EncodingOption = 'utf-8',
  ): Promise<ArrayBuffer | Buffer | string | unknown> {
    if (typeof pathOrResource === 'string') {
      const fullPath = path.isAbsolute(pathOrResource)
        ? pathOrResource
        : path.join(getSandstoneContext().workingDir, 'resources', pathOrResource)
      const extIdx = pathOrResource.lastIndexOf('.')
      const ext = extIdx === -1 ? pathOrResource : pathOrResource.slice(extIdx + 1)
      if (encoding === false || !TextEncodersSet.has(encoding) || BINARY_EXTENSIONS_SET.has(ext)) {
        return fs.readFile(fullPath, encoding === false ? undefined : encoding)
      }
      const text = await fs.readFile(fullPath, encoding)
      return (ext === 'json' || ext === 'mcmeta') ? JSON.parse(text as string) : text
    }
    const _path = pathOrResource.path
    if (_path[0] === 'minecraft' && pathOrResource._resourceType in RESOURCE_PATHS) {
      const value = await this.getVanillaResource(
        pathOrResource._resourceType as any,
        pathOrResource.name.slice(10),
      )
      assignToResource(pathOrResource, value)
      return value
    }
    // eslint-disable-next-line max-len
    const pathParts = [pathOrResource.packType.type]
    if (pathOrResource.packType.resourceSubFolder) {
      pathParts.push(pathOrResource.packType.resourceSubFolder)
    }
    pathParts.push(..._path)
    const fullPath = path.join(
      getSandstoneContext().workingDir,
      `resources/${path.join(...pathParts)}${pathOrResource.fileExtension ? `.${pathOrResource.fileExtension}` : ''}`,
    )

    const value = pathOrResource.fileEncoding === false
      ? await fs.readFile(fullPath)
      : await fs.readFile(fullPath, pathOrResource.fileEncoding)
    assignToResource(pathOrResource, value)
    return value
  }

  getVanillaResource<Resource extends JsonResourceTypes>(resourceType: Resource, path: string): Promise<JsonSymbolResource[Resource]>

  getVanillaResource<Registry extends REGISTRIES>(resourceType: `tag/${Registry}`, path: string): Promise<TagValuesJSON<Registry>>

  getVanillaResource<Type extends TextureType>(resourceType: 'texture_meta', path: `${Type}/${string}`): Promise<TextureMeta<Type>>

  getVanillaResource(resourceType: 'sounds'): Promise<JsonSymbolResource['sounds']>

  getVanillaResource(resourceType: Exclude<keyof typeof RESOURCE_PATHS, (BinaryResourceTypes | JsonResourceTypes | 'tag' | 'texture_meta' | 'sounds')>, path: string): Promise<string>

  getVanillaResource(resourceType: BinaryResourceTypes, path: string): Promise<ArrayBuffer | Buffer>

  getVanillaResource(resourceType: string, path?: string): Promise<unknown | string | ArrayBuffer | Buffer> {
    if (path === undefined) {
      if (resourceType === 'sounds') {
        const raw = this.mcMetaCache.get(
          'assets',
          ['assets', 'minecraft', `sounds.json`].join('/'),
          true,
        )
        return new Promise(async (res) => {
          res(JSON.parse(await raw))
        })
      }
      throw new Error('[SandstoneCore#getVanillaResource] How did you get here?')
    }
    if (resourceType in RESOURCE_PATHS) {
      const data = RESOURCE_PATHS[resourceType as keyof typeof RESOURCE_PATHS]
      const raw = this.mcMetaCache.get(
        data.pack,
        [data.pack, 'minecraft', ...data.path, `${path}${data.ext}`].join('/'),
        !BinaryResourceTypesSet.has(resourceType) as true,
      )
      if (data.ext === '.json' || data.ext === '.png.mcmeta') {
        return new Promise(async (res) => {
          res(JSON.parse(await raw) as never)
        })
      }
      return raw as never
    }
    const registry = resourceType.slice(4)
    const raw = this.mcMetaCache.get(
      'data',
      ['data', 'minecraft', 'tags', registry, `${path}.json`].join('/'),
      true,
    )
    return new Promise(async (res) => {
      res(JSON.parse(await raw))
    })
  }

  /** Run the visitor pipeline over a single node. */
  runVisitorsOn = (node: Node) => {
    const visitors = (this.useInlineTransforms
      ? inlineDefaultVisitors(this.pack)
      : defaultVisitors(this.pack)).filter((visitor) => !(
      visitor instanceof InitObjectivesVisitor
      || visitor instanceof InitConstantsVisitor
      || visitor instanceof AwaitBodyVisitor
      || visitor instanceof ThrowInlineVisitor
      || visitor instanceof ThrowPropagationVisitor
    ))

    for (const visitor of visitors) {
      visitor.onStart()
      visitor.visit(node)
      visitor.onEnd()
    }
  }

  generateResources(opts: { visitors: GenericCoreVisitor[] }) {
    const originalResources = new ResourceNodesMap(this.resourceNodes)

    // First, generate all the resources.
    for (const { resource } of this.resourceNodes) {
      resource.generate()
    }

    // Then, transform all the nodes with the given visitors.
    for (const visitor of opts.visitors) {
      visitor.onStart()

      for (const node of this.resourceNodes) {
        visitor.visit(node)
      }

      visitor.onEnd()
    }

    // Since visitors may change the resources, swap back to the previous ones.
    const finalResources = this.resourceNodes
    this.resourceNodes = originalResources

    return finalResources
  }

  async save(
    cliOptions: { fileHandler: (relativePath: string, content: any) => Promise<void>; dry: boolean; verbose: boolean },
    opts: { visitors: GenericCoreVisitor[] },
  ) {
    if (this._mcMetaCache) {
      if (!this.mcMetaCache.loaded) {
        await this.mcMetaCache.load()
      }
      await this.mcMetaCache.save()
    }

    const resources = this.generateResources(opts)

    const encoder = new TextDecoder()

    for await (const node of resources) {
      const { packType, fileExtension } = node.resource
      const _path = [packType.type, ...node.resource.path]

      if (packType.resourceSubFolder) {
        _path.splice(1, 0, packType.resourceSubFolder)
      }
      const resourcePath = path.join(..._path)

      let value: NonNullable<any>

      try {
        value = await node.getValue()
      } catch (e) {
        console.log('\n\n\n\n')
        console.log(node)
        throw e
      }

      if (cliOptions.verbose) {
        console.log(`Path: ${resourcePath}.${fileExtension}\n\n` + `${(() => {
          if (typeof value === 'string') {
            return value
          }
          if (!BINARY_EXTENSIONS_SET.has(fileExtension) && !isBinaryFileSync(value)) {
            return encoder.decode(value)
          }

          return `<Buffer: ${crypto.createHash('sha256').update(value).digest('hex')}>`
        })()}`)
      }

      if (!cliOptions.dry) {
        await cliOptions.fileHandler(`${resourcePath}.${fileExtension}`, value)
      }
    }
  }
}
