import { ensureLiveMC, startTests } from './__setup'
import { registerMathTests } from './math.test'
import { registerInlineFlowTests } from './inline_flow.test'
import { registerLnTests } from './ln.test'
import { registerLogTests } from './log.test'
import { registerAtan2Tests } from './atan2.test'
import { registerArcTests } from './arc.test'
import { registerTanhTests } from './tanh.test'
import { registerDeepProviderTests } from './deepProvider.test'
import { registerLoopTests } from './loop.test'
import { registerTrigTests } from './trig.test'

ensureLiveMC()

registerMathTests()
registerInlineFlowTests()
registerLnTests()
registerLogTests()
registerAtan2Tests()
registerArcTests()
registerTanhTests()
registerDeepProviderTests()
registerLoopTests()
registerTrigTests()

startTests()
