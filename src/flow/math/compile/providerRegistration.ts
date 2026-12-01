import type {
  FloatNumberProviderClass,
  FloatNumberProviderClassArguments,
  IntegerNumberProviderClass,
  IntegerNumberProviderClassArguments,
} from '../../../core/resources/datapack/numberProvider'
import type { SandstoneCore } from '../../../core/sandstoneCore'
import { MathProviderJson } from './mathProviderCompiler'
import { splitProvider, type ProviderFamily } from './providerSplitter'

// TODO: This function and file shouldn't exist, we should be using SandstonePack#NumberProvider directly

export const registerProvider = (
  core: SandstoneCore,
  family: ProviderFamily,
  name: string,
  json: MathProviderJson,
): FloatNumberProviderClass | IntegerNumberProviderClass => {
  const pack = core.pack

  const [namespace, resourceName] = name.includes(':')
    ? name.split(':')
    : [pack.defaultNamespace, name]

  let partIndex = 0
  const { json: outlined, parts } = splitProvider(json, {
    namespace,
    allocateName: () => `${resourceName}_part${partIndex++}`,
  })

  for (const part of parts) {
    if (part.family === 'integer') {
      pack.NumberProvider(
        'integer',
        part.name,
        part.json as unknown as IntegerNumberProviderClassArguments['json'],
      )
    } else {
      pack.NumberProvider(
        'float',
        part.name,
        part.json as unknown as FloatNumberProviderClassArguments['json'],
      )
    }
  }

  if (family === 'integer') {
    return pack.NumberProvider(
      'integer',
      name,
      outlined as unknown as IntegerNumberProviderClassArguments['json'],
    )
  }
  return pack.NumberProvider(
    'float',
    name,
    outlined as unknown as FloatNumberProviderClassArguments['json'],
  )
}
