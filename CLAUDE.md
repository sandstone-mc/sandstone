# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build Commands

- **Build**: `bun dev:build --silent` - Builds the project using a custom Bun Build based script
  - `--silent` or `-s` suppresses progress output (this is what you should default to for context preservation)
  - **`--silent` produces zero output on success.** No "Build completed" line, no summary, nothing. An empty result is the success signal. If you only see `$ bun run scripts/build.ts --silent` and a prompt, the build passed. Run without `--silent` to see the full pipeline log.
- **Watch**: `bun dev:watch` - Builds with watch mode
- **Type checking**: `bun dev:build:types` - Generates TypeScript declaration files only
- **Lint**: `bun lint` - Lints TypeScript files using OxLint
- **Format/Fix**: `bun format` - Lints and auto-fixes issues
- **Basic command syntax**: Do not add or run dedicated command-output tests for direct syntax additions; use build/type checks unless behavior beyond serialization changes.

## Runtime verification via `bun sand`

For debugging the integrated-test pipeline against a live MC server, use the bundled CLI script:

```bash
bun sand run "<mc-command>"
```

This is a package script for the sandstone library (same directory as this CLAUDE file) — the `sand` script auto-`cd`s to `tests/integrated/.server` and dispatches the command via the running daemon's RCON. Useful for spot-checking storage state:

```bash
bun sand run "data get storage __sandstone:variable"                       # dump full compound
bun sand run "data get storage __sandstone:variable math_24_sum_integ0001"  # specific path
```

Output format is the raw MC chat response — keys may use single quotes around IDs and unquoted compound keys with `[A-Za-z0-9_.\-+]+`. The Sandstone SNBT parser (`parseNBT` from `sandstone/variables`) handles either form.

Requires the daemon to be alive (an `bun test tests/integrated/` run leaves one behind; the endpoint file lives at `tests/integrated/.server/.sandstone/connect.url`).

### Integrated test scripts

The full test cycle uses three scripts:

```bash
bun run test:server:up        # Spawn a detached `sand connect` daemon in tests/integrated/.server
bun run test:integrated      # Run all integrated tests; pipe ALL output to .temp/integrated.log (silent on terminal)
bun run test:server:down     # Send --shutdown to the daemon
```

`test:server:up` is detached + unref'd, so the daemon survives the shell that started it. `test:integrated` does `rm -f .temp/integrated.log && bun test tests/integrated/ &> .temp/integrated.log` — the `&>` collapses stdout+stderr into the log, so the terminal stays silent while every line lands in `.temp/integrated.log` for grep. Read it after: `grep -nE '^ +[0-9]+ (pass|fail)|\(fail\)' .temp/integrated.log`.

**Do NOT run `test:server:up` / `test:server:down` yourself.** `test:integrated` starts the daemon on its own if one isn't already running (and reuses an existing one if it is). The up/down scripts exist only for the user to manually restart the daemon after a CLI change — if you've just edited `sandstone-cli/` and need the new build to be live, ask the user to run `test:server:down && test:server:up` instead of doing it yourself. Otherwise the harness owns the daemon lifecycle.

### Benchmark harness

`tests/integrated/benchmark/` holds an A-vs-B benchmark harness that reuses
the same integrated test server as the GameTest suite.

```bash
bun run test:bench funny_compare
```

which dynamically imports `tests/integrated/benchmark/<name>.ts` and
benchmarks the pair it exposes. `index.ts` is the harness; every other file
in the folder is a benchmark.

A benchmark file default-exports an object whose `a` and `b` are functions
taking a `SandstonePack` and returning the mcfunction they created:

```ts
import type { BenchmarkSpec, SandstonePack } from './types.js'

export default {
  setup: (pack: SandstonePack) => {
    pack.Objective.create('bench', 'dummy', undefined, { useDefaultNamespace: false })
    return pack.MCFunction('bench_setup', () => {
      pack.commands.scoreboard.players.set('#bench', 'bench', 0)
    })
  },
  a: (pack: SandstonePack) => pack.MCFunction('bench_add', () => { /* ... */ }),
  b: (pack: SandstonePack) => pack.MCFunction('bench_set', () => { /* ... */ }),
  iterationsPerTick: 10,
} as BenchmarkSpec
```

The types live in `tests/integrated/benchmark/types.ts` — `BenchmarkSpec`,
`BenchmarkTarget`, and a re-export of `SandstonePack` / `MCFunctionClass`,
so a benchmark file needs one import.

Import `sandstone` from the same `dist/exports/index.js` path the harness
uses — the pack is created *before* the benchmark file is imported, so both
must resolve to the same module instance to share the global pack.

The harness builds the pack, deploys it to
`world/datapacks/integrated_benchmarks/`, and shells out to
`sand bench --json` (the same way the test harness shells out to
`sand test --json`). The numbers land in
`tests/integrated/.server/.sandstone/bench-result.json`.

`setup` and `cleanup` are optional and run **once** around the whole batch
of profiling runs — not once per run.

### `tests/integrated/.server/` is sacred — treat it as read-only

**NEVER delete `tests/integrated/.server/`.** Not for a "clean rebuild", not to fix a stale state, not ever. If something looks broken in there, the bug is elsewhere — in source, in the CLI, in the daemon — never in the directory itself. The directory holds the live MC server's world, mods, generated datapacks, and the daemon's `.sandstone/connect.url` (whose PID is how `test:server:down` finds and kills the daemon). Clearing it strands the server process AND destroys every debugging artifact you might need to diagnose the actual problem.

If a stale daemon is wedged, run `bun run test:server:down` (the user runs it — see the up/down note above). If a test wrote unexpected state, read the offending file from inside `.server/` and reason about it. Never `rm`, never `mv`, never recreate the directory.

**Daemons don't "go stale" — they only need to be down'd when the CLI itself was rebuilt.** A long-running daemon serves any number of test runs perfectly. Only a fresh `sandstone-cli/lib/index.js` (a CLI rebuild) requires `test:server:down && test:server:up` to pick up the new binary. If something looks "wrong" in `.server/`, that is data, not rot — read it, don't reach for the reset button.

**Note**: The build scripts auto-retry on "Excessive complexity" TypeScript errors caused by stale types. If you see this error followed by "cleaning and retrying..." and the build succeeds, ignore it.

## Design Principles for State, Scope, and Naming

These are patterns that have come up in real bugfixes. Read these before designing new state, flags, helpers, or wrapping logic — most "this state needs save/restore" / "this needs a helper method" / "this needs a defensive check for case X" designs collapse into something simpler if you apply these.

### Scope is the call stack. State rarely needs save/restore.

If you're tempted to capture a value at the top of a function and restore it in `finally`, ask: **is this a chain scope or a persistence problem?**

- **Chain scope** — "anyone in this nested call chain should see this value, but it shouldn't leak past the outermost call." Solution: increment a depth counter at entry, decrement at exit. The depth counter IS the scope; no save/restore needed.
- **Persistence problem** — "this value should persist across calls until explicitly cleared." Save/restore is wrong here too — use a dedicated store with explicit `set`/`clear`.

The wrong move is treating a chain scope as a persistence problem: adding `prev = X; try { ... } finally { X = prev }` everywhere. It works but it's ceremony — the depth counter already gives you the lifetime. See the `commandSerializationDepth` + `macroAlreadyUsed` pattern in [`getValue()` macro check semantics](#getvalue-macro-check-semantics-commandserializationdepth--macroalreadyused).

**The signal that you've gotten it wrong:** you find yourself writing `prev = X` at the top and `X = prev` at the bottom of multiple functions in the same chain. There's probably a single depth counter that does the same job with no save/restore.

### Reset belongs at the entry point, not in a central coordinator.

When a piece of state needs to be "fresh" for each top-level invocation, put the reset at the entry of the thing being entered — not at a coordinator that "manages" it. Examples:

- Each `getValue` resets its own chain state when `depth === 0`. No central "I'm starting a serialization" hook.
- Each `MCFunctionClass.__call__` registers its own env vars when invoked. No "I'm starting a build, prep all the envs" pass.
- Each `MCFunction` thunk runs its own callback when called. No "I'm starting a pack, invoke all thunks" pass.

**The signal that you've gotten it wrong:** you have a setter somewhere and a separate resetter somewhere else, and they have to agree on timing. Or worse, a coordinator function that calls them in the right order. Push the reset into the entry point of the thing that owns the lifetime.

### Name state after the trigger event, not the resulting condition.

Compare:
- `inheritedFromMacroContext` — describes a state ("we're inside a macro context")
- `macroAlreadyUsed` — describes an event ("a macro was seen during this serialization chain")

The event name maps directly to the question the check asks: *"was a macro used?"* The condition name describes a derived property that has to be inferred from the event. Prefer event names.

**The signal that you've gotten it wrong:** the name contains "is", "current", "active", "context", "in", "inside" — words that describe a condition. Ask whether you can rename to describe what CAUSED the condition instead.

### Trust the call topology. Don't defend against hypothetical cases.

When designing state scope, ask: *does this case actually happen?* If not, don't write code for it. Examples:

- **Nested mcfunctions don't matter for per-chain state.** `save()` iterates `core.resourceNodes` and calls each `mcfunction.getValue()` independently — they don't nest. Don't write "what if mcfunction A's getValue calls mcfunction B's getValue?" defenses.
- **A flag isn't sticky across mcfunctions because no one reads it after `mcfunction.getValue` returns.** Don't add save/restore at the mcfunction boundary.
- **The `function <name> with storage <path>` dispatch doesn't trigger the target mcfunction's `getValue`.** It serializes to a literal string. Don't worry about dispatch chains.

**The signal that you've gotten it wrong:** you're adding defensive code "just in case" or "for correctness" without a concrete failing case. Strip it.

### Inline bookkeeping over extracted helpers for one-off wrapping.

If you're wrapping a single method with try/finally, increment/decrement, or save/restore, **don't extract a helper**. Inline the bookkeeping. The reader needs to see the full control flow in one place — extracting `_doTheActualWork` makes the lifetime management harder to follow.

**The signal that you've gotten it wrong:** the function is split into `getValue()` and `getValueImpl()` / `_getValue()` / `inner()`, with the outer doing the bookkeeping and the inner doing the work. Collapse them.

## Testing

**You MUST build before running tests.** The test files import from
`../dist/exports/index.js` — the built bundle, *not* `src/`. Running
`bun test` after editing `src/` without rebuilding silently tests the
**previous** build, so your changes appear to have no effect (or a
broken change appears to pass).

That said, **edits inside `tests/` do NOT require a rebuild** — they
only need the existing built bundle. Only re-run `bun dev:build` when
the library code under `src/` (or anything else that ends up in the
bundle) changes.

Always chain the build:

```bash
bun dev:build --silent && bun test
bun dev:build --silent && bun test tests/flow   # single suite
```

### `bun run test:update-snapshots` — DO NOT run unless explicitly told to

`bun run test:update-snapshots` sets `UPDATE_SAND_TESTS=1` and re-runs the
test suite, which bulk-accepts drift in two custom JSON snapshots:

- `tests/__snapshots__/signatures.json` — accepts any signature drift
  (rewrites all entries; clears `anyAllowed` flags that no longer apply).
- `tests/__snapshots__/bundle-sourcemap.declarations.json` — accepts any
  REMOVED or MOVED symbol without erroring. (Added symbols are
  auto-accepted on every successful run, with or without the env var.)

Without the env var, those tests throw on removals/moves and the
snapshots stay intact (a deliberate regression guard).

**Never run this unprompted.** If a snapshot test fails, surface the
diff to the user and wait for explicit per-case permission before
regenerating. Regenerating a snapshot you didn't intend to change can
silently mask real regressions (an accidentally moved class routes
to the wrong source file, an accidentally broadened signature slips a
`any` into the public API). The drift guard exists on purpose — let
the user decide what to accept.

For test-only iterations:

```bash
bun test                # no rebuild needed
bun test tests/flow      # no rebuild needed
```

A green `bun test` that you did not precede with a build proves nothing.

**When ADDING new tests, do not update snapshots.** A `bun test --update-snapshots`
run after adding tests will silently regenerate both the per-test snapshot
files (which is fine — that's auto-generated test output) and the
user-editable `tests/__snapshots__/signatures.json` (which is not — see
`### tests/__snapshots__/signatures.json` below). When adding tests, run
`bun test` without `--update-snapshots`, surface the failing snapshot, and
wait for explicit user permission before regenerating.

## Build Pipeline

The build (`scripts/build.ts`) is a 13-step pipeline that produces two
bundles (node + browser) and a stitched `.d.ts` tree under
`dist/_internal/`. The steps that touch code outside `src/`:

| Step | What | Lives in |
|------|------|----------|
| 4 | Bun bundle → `dist/_internal/index.js` (+ `index.js.map`) | `scripts/build.ts` |
| 5 | Hoist classes out of Bun's `__esm` wrappers | `scripts/plugins/fix-esm-init-order.ts` |
| 6–8 | Browser bundle + `__esm` hoist + banner | `scripts/plugins/browser-shims/`, same hoist plugin |
| 10 | Copy `types/*.d.ts` → `dist/_internal/types/` with rewrites | `scripts/plugins/bundle-declarations/copy.ts` |
| 10 | Generate main `dist/_internal/index.d.ts` + `.d.ts.map` | `scripts/plugins/bundle-declarations/{generate-main,source-maps}.ts` |
| 11–12 | Migrate `.d.ts` cross-references, emit re-export files | `scripts/plugins/migrate-dts-imports.ts`, `scripts/plugins/bundle-declarations/{extract-exports,import-grouping,sibling-specifiers,inline-imports}.ts` (also imported by `copy.ts`) |

### Bundle-declarations plugin

`scripts/plugins/bundle-declarations/` rewrites the per-file `.d.ts` so the
whole `dist/_internal/types/` tree compiles standalone (no self-imports,
every relative path explicit) and every per-file `.d.ts.map` produced by
`tsc` still resolves ctrl-click back into `src/`. Each per-file transform
runs in `copy.ts`:

1. **`fixDtsImports`** — `sandstone/foo` → relative paths with `.js`
   extensions. String-level via `MagicString`; do NOT switch to a
   TS-transform+printer approach (the printer re-formats multi-line type
   literals like `Tuple<...>` and `numberformat` unions, shifting every
   downstream line).
2. **`rewriteSiblingSpecifiers`** — `./X.js` → `./X/index.js` when
   `./X/` exists. Same string-level rule.
3. **`rewriteInlineImports`** — replaces `import("...").X` with
   `/*…*/X` where the comment is padded to the exact same length as the
   prefix, so the qualifier keeps its column. Collected imports become
   prepended `import type` statements.
4. **`printImportDeclarations`** — prepends the consolidated imports.

### Source map rewriting

After copy.ts finishes the body transforms it computes:

```ts
const lineShift = withImports.split('\n').length - content.split('\n').length
```

…then `shiftMappingsByLines(map, lineShift)` prepends `lineShift` empty
`;`-separated segments to the mappings string. That's a uniform line
shift of every gen-line mapping by `+lineShift`, which is correct because
the body transforms above do not change line/column layout (MagicString
only).

`scripts/check-dts-sourcemaps.ts` walks all `dist/_internal/types/**/*.d.ts.map`
and verifies token-to-source resolution for the first top-level
declaration in each file. Pass it `path:token1,token2` to narrow the
sweep. Exit code 0 on success, 1 on any mismatch — suitable for pre-commit
or CI.

**REMINDER**: When a resolved type contains `import("sandstone").*` or any `import("…")` qualifier referring back to the package itself, that is ALWAYS a library builder bug. Never dismiss it as "just how the LSP formats things" or as expected behavior. Source-level types are unqualified (e.g. `Score`); the builder emits `import("./index.js").Score` or similar because of a self-import cycle or a bad path rewrite in `scripts/plugins/bundle-declarations.ts` / `fix-dts-imports.ts` / `migrate-dts-imports.ts`. Treat it as a blocker and fix the builder.

**REMINDER**: Brand symbols for type-hacks (e.g. `Float`, `Integer` handle brands) **MUST be declared via `Symbol.for(...)`**, NOT via `declare const X: unique symbol`. The bundler hoist plugin (`scripts/plugins/fix-esm-init-order.ts`) only recognizes `Symbol.for(...)` as a brand declaration and hoists it ahead of the class definitions that reference it. A bare `declare const X: unique symbol` is inlined by Bun before the hoist pass runs, leaving the class referencing an undefined symbol — runtime crashes with `<BrandName> is not defined`. If you add a new brand, use:

```ts
const MyBrand = Symbol.for('sandstone.<scope>.<BrandName>')
```

The class declares the brand via a computed key field: `readonly [MyBrand]: true = true as const`.

## Todo Directory

The `todo/` directory contains planning and tracking documents for ongoing development. Currently empty.

## Code Architecture

Sandstone is a TypeScript library for generating Minecraft datapacks and resource packs programmatically. It provides a type-safe, fluent API with ~7,500 lines of source code across 200+ TypeScript files.

### Directory Structure

```
src/
├── arguments/           # Type-safe argument definitions
│   ├── generated/       # Auto-generated types from Minecraft data
│   │   ├── _builtin/    # Built-in Minecraft types (block states, custom data)
│   │   ├── _dispatcher/ # Dispatcher types for polymorphic features
│   │   ├── _registry/   # Registry types (ITEMS, BLOCKS, ENTITY_TYPES, etc.)
│   │   ├── assets/      # Resource pack asset types
│   │   ├── data/        # Datapack data types (advancement, loot, recipes)
│   │   ├── util/        # Utility types (GlobalPos, WeightedList)
│   │   ├── world/       # World block, entity, item component types
│   │   ├── registry.ts  # Main Registry type export
│   │   ├── dispatcher.ts
│   │   ├── pack.ts
│   │   └── util.ts
│   ├── resources/       # Resource argument definitions
│   │   ├── datapack/    # Advancement, loot table, predicate args
│   │   └── resourcepack/ # Atlas, blockstate, font, model args
│   └── *.ts             # Core argument types (basics, nbt, selector, coords)
├── core/                # Core engine and AST infrastructure
│   ├── sandstoneCore.ts # Central engine managing resources and MCFunctions
│   ├── nodes.ts         # AST node base classes (Node, ContainerNode, CommandNode)
│   ├── visitors.ts      # Visitor pattern for AST transformations
│   ├── Macro.ts         # Macro argument system
│   └── resources/       # Resource implementations
│       ├── resource.ts  # Base ResourceClass and ResourceNode
│       ├── datapack/    # MCFunction, Advancement, LootTable, etc.
│       └── resourcepack/ # Atlas, BlockState, Texture, Font, etc.
├── pack/                # Pack management and build system
│   ├── pack.ts          # SandstonePack main class
│   ├── packType.ts      # PackType definitions (datapack/resourcepack)
│   └── visitors/        # AST transformation visitors
│       ├── ifElseTransformationVisitor.ts
│       ├── loopTransformationVisitor.ts
│       ├── inlineFunctionCallVisitor.ts
│       ├── simplifyExecuteFunction.ts
│       └── ...
├── commands/            # Minecraft command implementations
│   ├── commands.ts      # SandstoneCommands registry
│   └── implementations/ # Individual command classes (50+ commands)
│       ├── block/       # clone, fill, place, setblock
│       ├── entity/      # attribute, damage, effect, summon
│       ├── player/      # gamemode, give, particle
│       ├── server/      # datapack, reload, difficulty
│       └── world/       # seed, weather, time, locate
├── variables/           # Variable and expression system
│   ├── Objective.ts     # Scoreboard objective wrapper
│   ├── Score.ts         # Scoreboard score variable
│   ├── Selector.ts      # Entity selector with fluent builder
│   ├── Data.ts          # NBT data path navigation
│   ├── Coordinates.ts   # Coordinate systems (absolute, relative, local)
│   └── nbt/             # NBT manipulation utilities
├── flow/                # Control flow abstractions
│   ├── Flow.ts          # Main Flow class (if/else, loops, switch)
│   ├── conditions/      # Condition types and builders
│   └── ...
└── index.ts             # Main entry point exporting public API
```

### Core Components

#### AST System (`src/core/nodes.ts`)
- **Node**: Abstract base for all AST nodes with `sandstoneCore` context
- **ContainerNode**: Nodes containing a body of other nodes (functions, loops)
- **CommandNode**: Represents Minecraft commands with arguments
- **MCFunctionNode**: Represents Minecraft functions as containers with context stack

#### SandstoneCore (`src/core/sandstoneCore.ts`)
Central engine managing:
- `resourceNodes`: Map of all created resources
- `mcfunctionStack`: Stack tracking active MCFunction context
- `enterMCFunction()` / `exitMCFunction()`: Context switching
- `currentMCFunction`: Getter for active function

#### Resource System (`src/core/resources/resource.ts`)
- **ResourceClass**: Abstract base for all resources with conflict resolution
- **Conflict strategies**: throw, replace, ignore, append, prepend, rename
- **Datapack resources**: MCFunction, Advancement, LootTable, Predicate, Recipe, Tag
- **ResourcePack resources**: Texture, BlockState, Model, Font, SoundEvent, Atlas

#### Visitor Pattern (`src/pack/visitors/`)

Visitors transform the AST before serialization. They run in sequence during `core.save()`.

**Visitor Base Class:**
```typescript
class GenericSandstoneVisitor {
  // Override to transform specific node types
  visitExecuteCommandNode(node: ExecuteCommandNode) {
    // Transform node, return replacement (or same node)
    return this.genericVisit(node)  // Recursively visit children
  }
}
```

**Execute-Related Visitors:**

| Visitor | Purpose |
|---------|---------|
| `UnifyChainedExecutesVisitor` | Merges `execute run execute run...` into single execute; unwraps empty executes (`execute run say hi` → `say hi`) |
| `SimplifyExecuteFunctionVisitor` | Inlines single-command MCFunctions called from execute |
| `ContainerCommandsToMCFunctionVisitor` | Extracts multi-command execute bodies into child MCFunctions |

**UnifyChainedExecutesVisitor Details:**
```typescript
visitExecuteCommandNode = (node) => {
  // Merge nested execute: execute.run.execute.run.say → execute.run.say
  if (node.body[0] instanceof ExecuteCommandNode) {
    node.body = chainedExecute.body
    node.args.push(...chainedExecute.args)
  }

  // Unwrap empty execute: execute run say hi → say hi
  const flattenedArgs = node.args.flat(1).filter(a => a != null)
  if (flattenedArgs.length === 0 && node.body.length === 1) {
    return this.genericVisit(node.body[0])  // Return child directly
  }
}
```

**Other Key Visitors:**

| Visitor | Purpose |
|---------|---------|
| `IfElseTransformationVisitor` | Transforms `_.if()` flow control into execute if/unless chains |
| `LoopTransformationVisitor` | Transforms `_.while()`, `_.forScore()` into recursive function calls; sets `loopExecute` on `LoopArgument` nodes |
| `SwitchTransformationVisitor` | Transforms `_.switch()` into MCFunctions with O(1) dispatch via macros |
| `InitConstantsVisitor` | Generates scoreboard objective creation commands |
| `InlineFunctionCallVisitor` | Inlines tiny MCFunctions to reduce function call overhead |

**Visitor Execution Order:**
Visitors run in a specific order defined in `pack.ts`. Order matters because:
- Flow transformations must run before container extraction
- Simplification visitors run after structural transformations
- Constant initialization runs early to set up scoreboards
- **SwitchTransformationVisitor runs before IfElseTransformationVisitor** since it creates IfNodes that need to be processed

#### "Async" Flow is Fake Async

Despite the `async` keyword in some user-facing docs, Sandstone does **not** use JS-level `async () => {...}` callbacks. `MCFunction` bodies, `_.await.sleep(...)`, `_.await.until(...)`, and all Flow control run **synchronously at compile time**. The "async" semantics happen at **Minecraft runtime** via the `schedule` command (and a tag/gametime poller when `asyncContext: true`).

This matters when writing tests, building tooling, or fixing visitor bugs:

- **Always use sync callbacks** in `MCFunction`, `execute.run`, `_.if`, `_.while`, `_.for`, etc.
- **Do NOT** write `async () => { await _.await.sleep(...) }` — the JS `await` has no effect on Sandstone, and the continuation will run outside any MCFunction context, producing broken output.
- The `_.await.sleep(...)` / `_.await.until(...)` calls are nodes added to the current MCFunction body. The post-sleep code lives in a separate continuation MCFunction (`<parent>/__sleep` or `<parent>/__until/_continuation`).
- `AwaitBodyVisitor` (the post-await visitor) splices the continuation body into the sleep/until mcfunction so the post-await code actually runs at runtime. It runs after `ContainerCommandsToMCFunctionVisitor`.

If you're adding new flow features, remember: compile-time sync, runtime-scheduled.

#### Switch Transformation Flow

The `SwitchTransformationVisitor` transforms `_.switch()` into efficient MCFunction dispatch:

**Score-based switches** (switching on a `Score`):
- Case functions are named by their value: `case_0`, `case_5`, `case_100`
- Score is copied to NBT storage, then used as macro: `function case_$(value)`
- Uses `execute store success` to detect if the macro function exists
- Falls through to condition cases / default if no match
- Can be inlined when switch is last node in parent MCFunction

**Data-based switches** (switching on NBT data):
- Uses O(1) NBT storage lookup to map values to sequential indices
- Case functions are named by index: `case_0`, `case_1`, `case_2`
- Lookup table initialized in `initMCFunction`
- Falls through to condition cases / default if no match

**Key implementation details:**

1. **enterContext with addNode=false**: When populating the IfNode body for data switches, pass `false` to `enterContext` to avoid auto-adding the node:
```typescript
// Pass false - we manually push ifNode to body later
switchMCFunction.node.enterContext(ifNode, false)
functionCmd(innerMCFunction.name, 'with', switchMCFunction.macroPoint!)
switchMCFunction.node.exitContext()
```

2. **Push IfNode before buildFallback**: The IfNode must be added to the body BEFORE calling `buildFallback`, because `buildFallback` may create an `ElseNode` whose constructor auto-adds it to the body. This ensures correct order `[IfNode, ElseNode]` for `IfElseTransformationVisitor`.

3. **Score switch inlining**: For Score-based switches, the macro call is isolated in a child function (`try_case`), so the main switch function body doesn't contain macros and can be inlined.

#### Loop Transformation Flow

Loops (`_.while()`, `_.for()`, etc.) undergo a multi-stage transformation:

**1. User Code Creates LoopNode:**
```typescript
_.while(foo.matches([0,10]), () => {
  say("foo")
  foo['+='](1)
})
```
Creates a `WhileNode` (extends `LoopNode`) with:
- `executeArgs`: The condition as execute subcommands
- `callback`: User's loop body
- `loopback`: Creates `IfStatement` containing `LoopArgument` for recursion

**2. LoopTransformationVisitor:**
- Transforms `LoopNode` → `ExecuteCommandNode` with `callbackName: 'loop'`
- Tracks `currentLoopExecute` while visiting children
- Sets `loopArgument.loopExecute = currentLoopExecute` on any `LoopArgument` found
- This reference is critical for later resolving the recursive call target

**3. IfElseTransformationVisitor:**
- Transforms the loopback's `IfNode` → `ExecuteCommandNode` with `callbackName: 'if'`
- Creates nested execute structure for the condition check

**4. ContainerCommandsToMCFunctionVisitor:**
- Extracts multi-command execute bodies into child MCFunctions
- For the loop execute: creates `parent/loop` MCFunction
- For the if execute: creates `parent/loop/if` (or `if2` on conflict) MCFunction
- **Critical**: Sets `executeNode.createdMCFunction` when creating the child function
- This allows `LoopArgument` to later resolve the correct function name

**5. SimplifyExecuteFunctionVisitor:**
- Finds execute nodes whose body is a single function call
- If that function contains only a `LoopArgument`:
  - Gets `loopArgument.loopExecute.createdMCFunction.name` (the loop function)
  - Replaces execute body with direct call to loop function
  - Deletes the intermediate if function
- **Important**: Must check `instanceof LoopArgument` BEFORE `instanceof CommandNode` since `LoopArgument` extends `Node`, not `CommandNode`

**Final Output:**
```mcfunction
# parent/loop.mcfunction
say foo
scoreboard players add counter __sandstone 1
execute if score counter __sandstone matches 0..10 run function namespace:parent/loop
```

**Key Fields for Loop Resolution:**
- `ExecuteCommandNode.createdMCFunction`: Set by `createMCFunction()`, stores the MCFunction created from this execute
- `LoopArgument.loopExecute`: Set by `LoopTransformationVisitor`, references the loop's execute node
- These together allow `LoopArgument` to produce `function <correct-loop-name>` at serialization or simplification time

**Visitor files** follow the naming convention `<transformationName>.ts` (e.g., `containerCommandsToMCFunction.ts`, `ifElseTransformationVisitor.ts`).

#### `isSingleExecute: true` at construction time won't work — but you don't need it

When `IfElseTransformationVisitor` builds an `ExecuteCommandNode` for an if/elseIf/else arm, you might think you need to set `isSingleExecute: true` so `ContainerCommandsToMCFunctionVisitor.createMCFunction` doesn't extract the arm's body into a child mcfunction. **Don't do that.** Two reasons:

1. **`ExecuteCommandNode`'s constructor calls `append(body)`, and `append` calls `exitContext()` on the current MCFunction when `isSingleExecute` is true.** Visitors run outside any MCFunction context, so setting `isSingleExecute: true` at construction throws `This operation is invalid when outside a MCFunction`. (You could flip the flag after construction, but see #2.)

2. **Even if you flip the flag after construction, it's unnecessary — `SimplifyExecuteFunctionVisitor` already undoes the extraction for you.** It runs after `ContainerCommandsToMCFunctionVisitor`, sees the `execute (no args) run function <child>` form, checks if the child mcfunction contains a single effective command, and if so deletes the child + replaces the execute's body with that command. So `execute if A run return 0` ends up inline regardless of whether `ContainerCommandsToMCFunctionVisitor` extracted it to a child.

   Verified empirically: setting `isSingleExecute = true` post-construction (or leaving it `false`) produces identical output for `_.if(A).return()` chains. The "child mcfunction" output you see in older snapshots was simply never visited by `SimplifyExecuteFunctionVisitor` because of an unrelated guard; the new return-path code avoids that guard by emitting the execute at chain-tail / single-if paths that `Simplify` does visit.

If you actually want to avoid the child mcfunction in the first place — e.g. to prevent `Say after` running when the if-body returns — the right place to intervene is **upstream in `IfElseTransformationVisitor`**: detect a chain whose last arm commits a bare `return` (or any return form) and route it through `handleMultipleNodes` (the inlined path) instead of the wrapper-extraction path. `Simplify` then never has work to undo because the child was never created.

**Rule of thumb:** trust `SimplifyExecuteFunctionVisitor`. If you find yourself flipping `isSingleExecute` in a visitor, you're probably fighting the wrong layer — move up to the visitor that builds the chain's execute nodes instead.

#### Node Serialization (`getValue()`)

Every node has a `getValue()` method that serializes it to mcfunction output:

```typescript
// CommandNode.getValue() returns the command string
sayNode.getValue()  // => "say hello"

// ExecuteCommandNode.getValue() requires exactly 1 child in body
executeNode.getValue()  // => "execute as @a run say hello"
// Throws if body.length > 1: "Execute nodes can only have one child node when toString is called."
```

The `getValue()` method is called during `core.save()` AFTER all visitors have transformed the AST. If a visitor fails to run, nodes may be in an invalid state for serialization.

#### `getValue()` macro check semantics (`commandSerializationDepth` + `macroAlreadyUsed`)

The reverse sanity check at `CommandNode.getValue` (`throw if !hasMacroArgs && this.isMacro`) needs to fire only when no enclosing command owns a `$(...)` — otherwise every inner command reached via `$.execute.as(...).run.foo()` would falsely report "no macro arg". Two `SandstoneCore` fields handle this: `commandSerializationDepth` (counter, incremented at each `getValue` entry, decremented before return) and `macroAlreadyUsed` (set true when the arg loop sees a macro arg; reset to false at depth===0 on entry). Both `CommandNode.getValue` and `ExecuteCommandNode.getValue` run the same increment/reset/decrement dance — execute extends `ContainerCommandNode`, not `CommandNode`, so it needs its own copy (see `src/core/nodes.ts` + `src/commands/implementations/entity/execute.ts`). Don't add a reset to `MCFunctionNode.getValue` — that's dead code, the depth counter on the entries already handles every chain's start.

#### Container Command Transformation Flow

`ContainerCommandNode` subclasses (like `ExecuteCommandNode`) have a `createMCFunction()` method that extracts multi-command bodies into child MCFunctions:

```typescript
// In ExecuteCommandNode
createMCFunction = (currentMCFunction: MCFunctionNode | null) => {
  if (this.isSingleExecute || !currentMCFunction) {
    return { node: this }  // No transformation needed
  }

  // Create child MCFunction with the execute's body
  const mcFunction = this.sandstonePack.MCFunction(`${currentMCFunction.resource.name}/${this.callbackName}`, ...)
  mcFunction.node.body = this.body

  // Replace body with single function call
  this.body = [new FunctionCommandNode(this.sandstonePack, mcFunction)]

  return { node: this, mcFunction: mcFunction.node }
}
```

**The transformation flow:**
1. User writes: `execute.as('@a').run(() => { say('a'); say('b') })`
2. Creates `ExecuteCommandNode` with `isSingleExecute=false` and 2 commands in body
3. During `save()`, `ContainerCommandsToMCFunctionVisitor` visits this node
4. Visitor calls `node.createMCFunction(currentMCFunction)`
5. Method creates child MCFunction containing the 2 commands
6. Execute's body is replaced with single `function` call
7. Now `getValue()` succeeds (body has exactly 1 child)

### MCFunction Context System

Understanding how commands are routed to the correct MCFunction is critical for implementing features like execute chains, macros, and async operations.

#### The MCFunction Stack (`sandstoneCore.mcfunctionStack`)
SandstoneCore maintains a stack of active MCFunctions:
```typescript
// Enter a function context - commands will go here
core.enterMCFunction(mcfunctionClass)

// Get current function (throws if outside any MCFunction)
const current = core.getCurrentMCFunctionOrThrow()

// Exit when done
core.exitMCFunction()
```

#### Node Context Stack (`MCFunctionNode.contextStack`)
Each MCFunction has its own context stack for nested structures (execute, if/else, loops):
```typescript
// Commands go to the TOP of the context stack
mcfunctionNode.enterContext(executeNode, exitOnBodyPop)
// ... commands added here go into executeNode.body ...
mcfunctionNode.exitContext()
```

**Key insight**: When you call a command like `say('hello')`, it:
1. Gets `core.getCurrentMCFunctionOrThrow()` to find the active MCFunction
2. Gets the top of that function's `contextStack`
3. Pushes the command node into that context's `body`

#### enterContext Pitfalls

The `enterContext` method has an `addNode` parameter that defaults to `true`:

```typescript
enterContext = (node: ContainerNode | ContainerCommandNode, addNode: boolean = true) => {
  if (addNode) {
    this.currentContext.append(node)  // Auto-adds to current context's body!
  }
  this.contextStack.push(node)
}
```

**Pitfall 1: Duplicate nodes when manually pushing**

If you call `enterContext(node)` and later manually push the same node to the body, you'll get duplicates:

```typescript
// WRONG - node gets added twice!
mcfunction.enterContext(ifNode)  // Auto-adds ifNode to body
// ... populate ifNode.body ...
mcfunction.exitContext()
mcfunction.body.push(ifNode)  // Duplicate!

// CORRECT - pass false to prevent auto-add
mcfunction.enterContext(ifNode, false)  // Does NOT add to body
// ... populate ifNode.body ...
mcfunction.exitContext()
mcfunction.body.push(ifNode)  // Only addition
```

**Pitfall 2: Node constructors that call enterContext**

Some node constructors (like `ElseNode`) automatically call `enterContext(this)`:

```typescript
export class ElseNode extends ContainerNode {
  constructor(sandstoneCore: SandstoneCore, callback: () => void) {
    super(sandstoneCore)
    // This auto-adds the ElseNode to the current MCFunction's body!
    this.sandstoneCore.getCurrentMCFunctionOrThrow().enterContext(this)
    callback()
    this.sandstoneCore.currentMCFunction?.exitContext()
  }
}
```

When creating such nodes in visitors, be aware they'll be auto-added to the body. If you only want to link them (e.g., via `nextFlowNode`), you may need to account for their position in the body.

**Pitfall 3: Order matters for if/else chains**

For `IfElseTransformationVisitor` to work correctly, nodes must be in the body in the correct order:

```typescript
// WRONG order - ElseNode added before IfNode
this.buildFallback(ifNode, ...)  // Creates ElseNode, auto-adds to body
mcfunction.body.push(ifNode)     // IfNode comes after ElseNode

// CORRECT order - IfNode first, then ElseNode
mcfunction.body.push(ifNode)     // IfNode added first
this.buildFallback(ifNode, ...)  // ElseNode auto-added after
// Result: [IfNode, ElseNode] - correct order for visitor
```

#### Execute Command Internals

`ExecuteCommandNode` extends `ContainerCommandNode` and has special context management for the fluent `.run` API.

**Key Properties:**
- `isSingleExecute`: `true` for `.run.command`, `false` for `.run(() => {...})` callbacks
- `pendingCommit`: Set when `.run` is accessed on an uncommitted execute; triggers commit after body receives command
- `args`: Array of subcommands like `[['as', '@a'], ['at', '@s'], ['positioned', '0 0 0']]`
- `body`: Child command(s) that run after the execute modifiers
- `createdMCFunction`: Set by `createMCFunction()` when body is extracted to a child MCFunction; used by `LoopArgument` to resolve recursive call targets
- `macroStorage`: If set, the child function is called with `function <name> with storage <macroStorage> {}`

**The `.run` Getter Flow:**

```typescript
// execute.positioned(...).run.say('hello')

get run() {
  const node = this.getNode()  // Get or create ExecuteCommandNode

  return new Proxy(commands, {
    get: (_, prop) => {
      // Mark for deferred commit if not already committed
      if (!node.commited) {
        node.pendingCommit = true
      }
      // Enter execute's context (commands go to execute.body)
      mcfunction.enterContext(node, false)  // false = don't add node yet
      return commands[prop]
    }
  })
}
```

**Context and Commit Lifecycle:**

1. **Subcommand commits execute**: `.positioned(...)` calls `subCommand([...], ExecuteCommand, executable=true)` which commits the execute to MCFunction
2. **`.run` enters context**: Pushes execute onto `contextStack`, subsequent commands go to `execute.body`
3. **Child command commits**: `say('hello')` creates node, commits to current context (the execute)
4. **`append()` handles cleanup**: Exits context AND commits execute if `pendingCommit` was set

```typescript
// In ExecuteCommandNode
append = (...nodes: Node[]) => {
  for (const node of nodes) {
    this.body.push(node)
    if (this.isSingleExecute) {
      // Exit context first (parent becomes current)
      mcfunction.exitContext()
      // Then commit this execute to parent if pending
      if (this.pendingCommit && !this.commited) {
        this.commit()  // Adds execute to parent context
      }
    }
  }
}
```

**Nested Execute Chains:**

For `execute.positioned(...).run.execute.run.say('hi')`:
1. Outer execute committed via `.positioned`
2. `.run.execute` enters outer's context, returns NEW ExecuteCommand (inner)
3. `.run.say` on inner enters inner's context
4. `say('hi')` commits to inner's body
5. Inner's `append()` exits inner context, commits inner to outer's body (current context)
6. Outer's `append()` exits outer context (outer already committed)

Result: `execute positioned 0 0 0 run execute run say hi` (visitor simplifies later)

**Single vs Multiple Command Mode:**

```typescript
// Single command: isSingleExecute=true (default)
execute.as('@a').run.say('hi')
// - One command in body, stays as single execute node

// Callback mode: isSingleExecute=false
execute.as('@a').run(() => { say('a'); say('b') })
// - Multiple commands in body
// - ContainerCommandsToMCFunctionVisitor extracts to child MCFunction
```

**IMPORTANT - isSingleExecute in Visitors:**
When creating `ExecuteCommandNode` during visitor transformation, always use `isSingleExecute: false` even for single-command bodies. The `append()` method has special behavior when `isSingleExecute: true` that calls `getCurrentMCFunctionOrThrow().exitContext()`, which fails during visitor passes (no active MCFunction context). Simplification of single-command executes should happen in later visitors like `SimplifyExecuteFunctionVisitor`, not by setting `isSingleExecute: true`.

#### Building a `SandstoneCommands` proxy (`.run`-style APIs)

Several APIs expose a command body by proxying `SandstoneCommands`: `_.if(cond).run.<cmd>`, `.else.run.<cmd>`, `_.return.run.<cmd>`, `_.with(env).<cmd>`. They all follow the same contract, and getting it wrong produces a bug that is invisible in the common case.

**The rule: the `get` trap must return the raw property. Never a wrapper function.**

```typescript
// ✅ CORRECT — hand back the real value
const commands = new Proxy(commandsSource, {
  get: (target, p, receiver) => {
    // Skip incidental probes (util.inspect, `then` on await, ...) so they
    // don't open a context that never closes.
    if (typeof p === 'symbol' || !(p in target)) {
      return Reflect.get(target, p, receiver)
    }
    node.enterSingleCommand(parentMCFunction)  // node closes it in append()
    return (target as any)[p]
  },
}) as SandstoneCommands<false>

// ❌ WRONG — returns a function, so property chains die
get: (_t, p, _r) => {
  parentMCFunction.enterContext(clauseNode)
  return (...args: unknown[]) => {              // `.execute` is now a function
    const result = (commandsSource as any)[p](...args)
    while (parentMCFunction.contextStack.length > parentDepth) {
      parentMCFunction.exitContext()
    }
    return result
  }
}
```

**Why the wrong version looks fine.** Commands come in two shapes. Directly-callable ones (`say`, `give`, `tellraw` — registered via `bind(...)`) work through a wrapper, because `wrapper('hi')` just forwards. Commands whose API continues through *property access* (`execute`, `data`, `scoreboard`, `effect`, and every class with subcommands) do not: `.execute` returns the wrapper function itself, so `.execute.as` is `undefined`. A proxy tested only with `.run.say(...)` will pass while `.run.execute.as('@a').run.say('hi')` throws `X.as is not a function`.

**Consequence: the proxy cannot own the context exit.** Popping the context after the command finishes requires intercepting the call, which requires returning a function — the exact thing that breaks chaining. So the *node* has to close its own context, via an `append()` override that fires when the command commits:

```typescript
append = (...nodes: Node[]) => {
  for (const node of nodes) {
    this.body.push(node)
    if (this.isSingleCommand) {
      // Pop the whole way back, not one level: a sleep (or other await)
      // inside the command enters a context without balancing it.
      while (parentMCFunction.contextStack.length > this.depth) {
        parentMCFunction.exitContext()
      }
    }
  }
  return (nodes.length === 1 ? nodes[0] : nodes) as any
}
```

Reference implementations: `ReturnRunCommandNode.append` (`server/return.ts`), `FlowClauseNode` (`flow/if_else.ts`, shared by `IfNode`/`ElseNode`), `WithClass` (`flow/macro/with.ts`).

**Also watch for:**

- **Nodes not yet in a parent body.** `_.if(cond)` without a callback never commits its `IfNode` — the `IfNode` constructor skips body-gen for an empty callback. The first `enterContext(this, addNode=true)` is what adds it, so re-entry must pass `false`. `FlowClauseNode.addedToBody` tracks this. `ElseNode` and `ReturnRunCommandNode` are already committed by their constructors; don't double-add them.
- **Macro routing.** Route through `pack.macroCommands` (not `pack.commands`) when the body runs in a macro context, so `isMacro` propagates — see the `isMacro` note in the Macro System section. `_.with(env)` does this, which means *every* command reached through it must consume an env var: `getValue()` throws symmetrically, both for macro args on a non-macro node and for a macro-declared node with no macro args.
- **The chain ends at the command.** `.run.<cmd>` returns the command's `FinalCommandOutput`, not the statement — so `.else` / `.elseIf` must hang off the callback form (`_.if(cond, cb).else.run.<cmd>`) or a separately held statement, never off `.run.<cmd>`.

#### Deferred Execution with autoCommit
Commands normally commit immediately when created. Use `autoCommit=false` to defer:
```typescript
// Normal: command is added to current context immediately
const exec = new ExecuteCommandClass(pack)  // commits on creation

// Deferred: build up the chain without committing
const deferred = new ExecuteCommandClass(pack, undefined, false)
// ... add subcommands ...
// Later: manually add to context or create child function
```

This is essential for `createDeferredMacroExecute` which builds execute chains that will be wrapped in macro-enabled child functions.

### Macro System

**Mental model:** Sandstone macros are NOT JS `async`. `$(env_0)` is substituted by Minecraft at runtime when the mcfunction is invoked via `function <name> with storage <envPath>`. Sandstone's job: emit the right mcfunction body, register env variable names, generate the temp storage + dispatch command at the call site.

```
Caller (mcfunction)              Target mcfunction (macro body)
==================              ===============================
$data modify storage foo.env_0
    set from storage bar         $playsound ... $(env_0)
function target with storage foo
```

MC does the substitution at invocation time; the static mcfunction file stays the same across calls.

#### Three layers

1. **MacroArgument** (`src/core/Macro.ts`): base class for any value that can be a macro. Holds a `local: Map<fnName, varName>` (which variable name to use inside a given mcfunction) and a `toMacro()` method that returns `$(varName)`.

2. **`isMacro` propagation** (`src/commands/helpers.ts`): every `CommandArguments` carries an `isMacro: boolean` flag. `getNode()` writes `node.isMacro = node.isMacro || this.isMacro` so nodes inside a macro MCFunction inherit the flag from their enclosing context. Crucial because visitors need the flag at *visit time*, before `getValue()` would set it lazily from a `$`-prefix. Without propagation, `WithNodeVisitor`'s optimization 2 (hoist extracted-execute prefix) and similar visitors can't decide whether to inject `$(...)` references.

3. **MCFunction param shapes**: see next section.

#### MCFunction Parameters vs Environment Variables
```typescript
// Environment variables: captured from outer scope, array as 2nd arg
const envVar = Data('storage', 'test', 'value')
MCFunction('test', [envVar], (_loop, param: Score) => {
  // envVar -> $(env_0)    (auto-bound at construction, can't be overridden at call)
  // param  -> $(param_0)  (passed as argument at call time)
})

// When called: test(newEnvValue, paramValue)
// - newEnvValue overrides envVar
// - paramValue is the param
```

The 2nd-arg array form (`[envVar]`) means "capture from outer scope"; at runtime you can still override by passing a new value, but the original name stays `env_0`. Parameters declared in the callback signature are passed positionally each call.

**Returning the callback is NOT automatic.** Sandstone processes the body during construction. To force a body to actually emit, call the thunk: `MCFunction('macro_flow', [x], () => { /* body */ })()`. Without the trailing `()`, the function is defined but the body never runs and visitors see nothing.

#### Template literals with DataPoints
Inside a `say(\`got ${entry}\`)` template, `${entry}` is just `String(entry)` — DataPoints don't auto-coerce to SNBT in template strings, so it serializes as `[object Object]`. Use tellraw with an array instead:
```typescript
tellraw('@a', ['got', entry])   // element-wise serialization, real SNBT
```

#### Creating Macro-Enabled Child Functions
Use `createDeferredMacroExecute` for commands that need macro storage:
```typescript
const deferred = new ExecuteCommandClass(pack, undefined, false)
return createDeferredMacroExecute(pack, deferred, {
  childFunctionName: '__my_macro',
  prependArgs: (envNames) => [['as', `$(${envNames[0]})`]],
  env: [someMacroVariable],  // OR use macroStorage for explicit storage
})
```

#### `_.with()` macro pattern (`src/flow/macro/with.ts`)
`_.with([foo, bar], cb)` lifts `cb`'s body into a child macro mcfunction (`<parent>/__with_macro`). Each env var is registered as `env_N`. The call site emits the temp storage with the current values + `function <__with_macro> with storage <temp>`. Two `_.with()` patterns produce equivalent output regardless of which way the execute is nested:
```typescript
// Both → __with_macro.mcfunction with $playsound ..., then either:
_.with([volume], () => execute.as('@a').at('@s').run(() => $.playsound(...)))
execute.as('@a').at('@s').run(() => _.with([volume], () => $.playsound(...)))
```

The `WithNodeVisitor` (`src/pack/visitors/withTransformationVisitor.ts`) has two optimizations: hoist a single non-macro `execute` prefix onto the parent body (drop the wrapper), and hoist an extracted-execute's prefix off the wrapping mcfunction (move prep + WithClass into the grandparent).

**Env registration must run before the callback.** A macro callback can resolve env vars eagerly (give's component branch, `data.modify.value`'s `nbtResolver`, `isMacroArgument` checks). Anything that runs `id.toMacro()` during the callback needs `id.local` populated for that scope — the lookup key is the child MCFunction's own name, not the host, because that's what `MCFunctionClass.__call__` keys by (see `src/flow/macro/with.ts`).

### Debugging Context Issues

Context bugs manifest as commands appearing in wrong functions or being orphaned. Common symptoms:
- Commands from later in the code appear inside earlier execute blocks
- Commands disappear entirely (orphaned nodes)
- "Execute nodes can only have one child" errors during save

**Debugging Steps:**

1. **Check context stack**: Add logging in `enterContext`/`exitContext` to trace stack state
2. **Verify commit timing**: Ensure execute nodes are committed before their context is needed
3. **Check `pendingCommit`**: For `.run.command` patterns, execute must commit after body receives command
4. **Trace nested executes**: Each `.run` access enters context; ensure matching exits

**Common Pitfalls:**

| Issue | Cause | Fix |
|-------|-------|-----|
| Commands go to wrong execute | Context not exited after previous execute | Ensure `append()` calls `exitContext()` |
| Execute is orphaned | Never committed to parent | Use `pendingCommit` or ensure subcommand commits |
| Nested execute loses inner | Inner execute not added to outer's body | Inner must commit while outer's context is current |
| Double commands | Node committed multiple times | Check `commited` flag before `commit()` |

**Key Invariants:**
- `contextStack[0]` is always the MCFunction itself
- After a single execute completes, `contextStack.length` should return to previous value
- Every `enterContext` needs a matching `exitContext`

### Key Design Patterns

- **Visitor Pattern**: AST transformations in `src/pack/visitors/`
- **Builder Pattern**: Fluent API for commands, selectors, data paths
- **Resource Registry**: Central management with conflict resolution
- **Context Management**: Stack-based context for nested structures
- **Type Safety**: Generated registry types + TypeScript generics

### Math DSL — Numeric Kinds

`src/flow/math/` implements the `_.Math(...)` DSL. Every expression node
carries a `kind` (`'float'` | `'integer'`, see `MathExpressionNode.ts`), and
that kind picks **which MC provider family the expression compiles into**:

| kind | provider family | resource | command |
|---|---|---|---|
| `float` | `minecraft:context_float_provider` | `data/<ns>/context_float_provider/*.json` | `data modify … set compute default float <provider>` |
| `integer` | `minecraft:context_int_provider` | `data/<ns>/context_int_provider/*.json` | `data modify … set compute default integer <provider>` |

**The numeric tower: the widest kind wins.** An operator's result kind is
the widest among its receiver and its operands — an integer combined with
a float is a float. The rule is LOCAL to each expression: it never
consults the math block's schema. A block can hold SEVERAL chains at
once — an integer one feeding an integer operand, a float one feeding a
float operand — and each decides its own context from the values that
actually flow through it.

**The two contexts are bridged by MC's `from_int` / `from_float`.** MC's
provider families are separate, and these are the only bridges:

| bridge | direction | semantics |
|---|---|---|
| `from_int` | int → float | widens exactly (an int always fits a float) |
| `from_float` | float → int | **truncates toward zero** — `from_float(-2.5)` is `-2`, not `-3` (verified live against the server) |

A mismatched operand is bridged **where it's consumed**:
`NumericCoalescingVisitor` wraps it in a `ConversionNode`
(`src/flow/math/ast/nodes/conversion.ts`), which the lowering pass compiles
into the matching provider.

```ts
// A float chain with a score in it — the score holds an integer, and
// MC's float provider family has no `score` provider, so it's read
// through the int family and widened.
_.Math(Float, (math, x: Float) => {
  math.return(x.multiply(math.float(0.5)))
})(score)
// → mul(from_int(score), 0.5f)   →  7.0 × 0.5
```

`NumericCoalescingVisitor` runs after the algebraic pass (which can change
an operator's kind) and before the constant folder (which folds a
conversion of a constant source — `from_float(2.5)` folds to `2`).

**The block's schema fixes the kind of the RESULT.** `_.Math(Integer, …)`
vs `_.Math(Float, …)` says what the block produces; a chain whose result
has the other kind is bridged at the block boundary (`coerceToBlockKind`
in `multiStatementEmit.ts`). So an integer block that adds a float
computes the sum in float and truncates the RESULT — `5 + 2.5` is `7.5`
→ `7`, and `5 + (-2.5)` is `2.5` → `2`.

**Inputs carry their own kind.** Each input's kind is intrinsic to the
value, and the runtime binds it to a handle of the matching class — the
declared position type and the runtime handle always agree:

| input | kind | handle |
|---|---|---|
| `NBT.int(69)` / `NBT.byte` / `NBT.short` | integer | `Integer` |
| `NBT.float(1.5)` / `NBT.double` | float | `Float` |
| `dp.integer()` — an integer-typed DataPoint | integer | `Integer` |
| a plain DataPoint | float (read as a double — MC's default NBT number kind; MC converts an int tag on the way out) | `Float` |
| a `Score` | integer (scores hold integers) | `Integer` |
| a bare `number` | float | `Float` |

`ExpandInputs` reflects this: a `Float` position takes floats, plain
DataPoints and float NBT constants; an `Integer` position takes integers,
integer-typed DataPoints, scores and integer NBT constants. Want the
other context? Build it explicitly — `_.float(score)` reads a score as a
float (`from_int`), `_.integer(dp)` reads a path as an integer.

**NBT numerics are operands everywhere.** An NBT numeric primitive
(`NBT.int(3)`, `NBT.byte(1)`, `NBT.short(2)`, `NBT.float(2.5)`,
`NBT.double(1.5)`) is a *typed* numeric value, so it is accepted
anywhere the math DSL takes an operand — the handle operators
(`x.add(NBT.int(3))`), the comparisons (`x.equals(NBT.int(4))`), the
`math.float` / `math.integer` constructors, the aggregate and binary
helpers (`math.sum`, `math.subtract`, …), the unary helpers
(`math.sqrt`), `math.random`'s bounds, `math.pick`'s values, the
switch's case values, and the `for` loop's bounds.

Unlike a bare number — whose kind comes from the receiving chain — an
NBT primitive carries its **own** kind, exactly like a block input:
`NBT.int(3)` is an integer operand, `NBT.float(2.5)` a float one. The
numeric tower bridges it where the contexts meet, so
`x.add(NBT.float(2.5))` in an integer chain widens the chain (the
tower's "widest kind wins"), and `x.equals(NBT.float(2))` compares in
the float context with the integer side bridged by `from_int`.

**The two families have different operator sets.** MC's int context has no
`sqrt` / `sin` / `cos` / `ceil` / `floor` / `round` / `truncate` /
`length` provider. The int context does have `floor_div` / `floor_mod`,
which the float context lacks. `src/flow/math/compile/mathProviderCompiler.ts`
holds one op table per family; an op missing from a family's table raises.
A float-only op used inside an integer block is fine — the whole float
sub-expression is bridged at the block boundary.

**Division and modulo have two modes**, matching MC's int providers:

| op | MC provider | rounds |
|---|---|---|
| `divide(a, b)` / `x.divide(b)` | `floor_div` | toward −∞ |
| `divide(a, b, false)` / `x.divide(b, false)` | `div` | toward 0 |
| `modulo(a, b)` / `x.modulo(b)` | `floor_mod` | toward −∞ |
| `modulo(a, b, false)` / `x.modulo(b, false)` | `mod` | toward 0 |

The floored mode is the default. `floor_mod` solves
`(floor_div(l, r) * r) + x = l`; `mod` solves `(div(l, r) * r) + x = l`
(so `mod(-5, 2)` is `-1`, `floor_mod(-5, 2)` is `1`).

**Constant folding is kind-aware.** `ConstantFoldingVisitor` rounds float
folds through `Math.fround` (MC's single precision) but leaves integer
folds exact — `Math.fround(16777217)` is `16777216`, which would silently
corrupt an integer. Integer `div` / `mod` fold with Java's truncating
semantics; `floor_div` / `floor_mod` fold toward negative infinity; the
integer `avg` truncates the sum by the count (MC's documented behaviour).
The integer division helpers correct the quotient against the exact
product — `Math.trunc(a / b)` alone can round the quotient across the
truncation boundary.

**Integer values are 32-bit.** MC's integer number providers use Java's
`int`, so an out-of-range integer silently evaluates to **0** at runtime
(verified in-game: `add [1, 2147483647]` → `0`). A constant fold can't
reproduce that, so `LiteralNode` rejects any integer outside
`-2147483648 … 2147483647` at construction — a compile-time error beats
a pack that quietly computes the wrong number.

**Constant folding is partial, not all-or-nothing.** An aggregate folds
the part of it that is constant: `add([x, 1, 2, 3])` becomes
`add([x, 6])`, `min([x, 5, 3])` becomes `min([x, 3])`. Only `add`
(their sum), `mul` (their product), `min` (the smallest) and `max` (the
largest) fold — `avg` and `length` count their inputs, so their
constants are part of the count. The aggregate's FIRST input is left
alone: it is the chain's root (the handle's own value), and folding it
would change the chain's identity.

The float family folds the constants in double precision and rounds
once, where MC's runtime rounds after every operation. The folded
value is the more accurate of the two — it has fewer roundings in it.

**Output field names must be snake_case.** A record output's field names
end up in the provider resource names, and MC's resource ids only allow
`[a-z0-9._-]` — a capital letter makes the provider file unloadable
(*"Invalid path in pack"*) and the registry lookup for it fails at
runtime. `_.Math({ floorDiv: Integer }, …)` therefore throws at the
`_.Math` call, before anything is generated.

**`.score()` is integer-only.** A math output is normally read with
`.data()` (an NBT storage path). An integer output can also be read as
a `Score` with `.score()` — a score holds integers, so the float handle
doesn't offer the method at all (neither in the types nor at runtime).

The score is filled from the result path with
`execute store result score <score> run data get storage <path>` — MC's
`data get` yields the stored number as the command's result. The command
is emitted at the call site, which lands it AFTER the math block's own
commands (the bridge's body is spliced in at the `_.Math(...)` call), so
the score is read after the math has run.

**`toProvider()` collapses a math block into a single number provider.**
A math block normally runs as a sequence of `data modify … set compute`
commands, with the chain's intermediate values materialised through
storage. `toProvider()` produces the other shape — one nested provider tree
that MC evaluates on demand, with no intermediate storage at all:

```ts
const damage = _.Math(Integer, (math, x: Integer) => {
  math.return(x.multiply(math.integer(2)))
})

// → data/<ns>/context_int_provider/<name>.json
const provider = damage.toProvider(dp)
```

The args are the math block's own inputs (`ExpandInputs<P>`) — the same
ones a call would take; a math block with no inputs takes none here
either. The provider class follows the schema's kind: an integer math
block yields an `IntegerNumberProviderClass`, a float one a
`FloatNumberProviderClass`.

**`toProvider()` is typed only for a SINGLETON schema.** A provider holds
one value, so a record output has no provider equivalent. The method is
therefore added to the type by the `SingletonProviderMethod` conditional
type, not declared as a class member — a public member would show up in
`keyof` for record schemas too. At runtime the property is installed with
`Object.defineProperty` in the constructor and the record case throws
(*"a math block with a record output can't become a single number
provider"*).

**Gotcha — the int handle's `add`/`multiply` used to be no-ops.** They built
the aggregate node but never swapped it into the handle, so `x.add(1)` left
the handle pointing at its old value. Fixed: both now `setNode(...)` and
chain from `this.node` (not `this.startNode`), matching the float handle.

### Math DSL — Control Flow

`src/flow/math/` implements the math block's branches. A branch
structure IS the block's result: it compiles to ONE number provider
that MC evaluates lazily, at read time.

| structure | provider |
|---|---|
| `if` / `elseIf` / `else` chain | nested `conditional` (`{condition, on_true, on_false}`) |
| `switch` / `case` | `number_dispatcher` (`{cases: [{condition, value}], default}`) |

The conditions are MC's `minecraft:int_value_check` /
`minecraft:float_value_check` predicates — their `value` is a provider
and their `test` bounds are providers too, so MC evaluates the
comparison itself (no score round-trip, no precision loss).

**The model.** A math block's body is a sequence of statements, and the
result is "the value of the first branch whose condition holds" — the
semantics of a straight-line sequence of early returns:

- A branch **with** a `_.return(...)` is **terminal** — the flow after
  it isn't evaluated.
- A branch **without** a return but **with** a nested branch
  contributes the nested branch's value (the nested branch's own false
  path continues past the enclosing branch).
- A branch with **neither** contributes nothing: its body doesn't
  affect the result, so the condition is dropped and the flow
  continues. (A branch that only mutates a handle is such a branch —
  the mutation is a chain node, not a body statement.)
- An `if` chain's false path moves to the next clause; an `else` is
  the chain's fallback; a chain without an `else` continues into
  whatever follows the chain — the next branch structure, or the end
  of the block.
- **Every path must produce a value.** The end of the block is *not* a
  value: an `if` with no `else`, an `elseIf` chain with no final
  `else`, or a `switch` with no `default` is a **compile error**, not
  a silent zero. A zero would hand the caller a number nobody chose,
  and the block's result would quietly differ from what the source
  says.

So several root-level `if`s are fine (they fold into one provider,
first match wins) as long as the last one is covered, and branches
nest freely — an inner chain inherits the enclosing chain's `else` as
its fallback.

**Dead stores.** Straight-line code that follows a branch can never
affect the result (the branch's `else` already covers the path that
reaches the end), so its chain update is a dead store. The plan
builder drops it: the branch provider inlines the whole chain from
its root, so it never reads a handle's intermediate storage, and an
update whose storage nobody reads emits neither a command nor a
provider file.

**Branch values are snapshots.** A branch's value is the expression
captured by its `_.return(...)` — the handle's node AT THAT MOMENT.
Compiling it directly (not through the chain-read substitution)
inlines the whole chain from its root, so the branch's provider is
self-contained: it doesn't depend on a chain update having run
first.

**Comparisons against a computed bound.** MC's value-check ranges take
providers as their bounds, so `==` / `!=` / `<=` / `>=` against a
computed value are exact. A STRICT comparison needs an exclusive
bound and MC's ranges have no exclusivity flag, so it is rewritten:

- Integers: the bound becomes a provider expression — `y - 1` / `y + 1`
  — so `x < y` is the range `(-inf, y-1]`.
- Floats: there's no "the float just below y" provider, so the VALUE
  side is rewritten instead — `x < y` ⟺ `floor(x - y) <= -1`.

**A record output with a branch** compiles per field: each output
field gets its own provider, picking that field's expression out of
the branch's returned record.

**The constant folder must not touch the chain.** `ConstantFoldingVisitor`
used to DROP an `elseIf`/`else` chain whose condition folded to a
constant. That's wrong under the provider model — the chain's value is
resolved by the branch compiler (which owns the "first match wins"
semantics), which resolves a statically-known condition itself: a
clause whose condition is always false is skipped, one whose condition
is always true takes the chain (the rest is dead code).

**Gotcha — a nested branch's `parentMathFunction`.** `MathFlowClauseNode`
resolves its parent by scanning DOWN the math stack to the container
that carries the node trail (`allNodes`). The stack top is the
enclosing CLAUSE when a branch is nested — a clause has no
`balanceContext`, so taking the stack top as the parent crashes on the
first nested branch.

**Loops are unrolled, and the compiler has to be able to COUNT them.**
`_.Math.for` counts its iterations at compile time and inlines the body
once per iteration — a loop whose count the compiler can't derive is a
compile error, not a wrong result. `_.Math.while` isn't supported: a
while loop has no iterator, so there's nothing to count.

The count comes from the **static analysis** of the loop's iterator and
condition (`src/flow/math/visitors/mathLoopAnalysis.ts`):

| what | has to be |
|---|---|
| the starting value | a constant |
| the step | a constant added to the iterator (`it['+='](1)`) |
| the condition | a static bound — the iterator compared against a literal |

A **dynamic** bound is fine as long as it is `and`-ed with a static one:
the loop ends at whichever conjunct fails first, so the static conjunct
is what caps the count. `_.for(0, i => i['<'](limit), …)` with a
dynamic `limit` alone is refused — the compiler can't know when it
ends.

The cap is **100 iterations**. It is not a speed tradeoff (an unrolled
body is always faster than the recursive lowering) — it is a size
limit: the unrolled body lands in the provider tree, and MC's JSON
parser refuses to nest deeper than 255 levels.

The unroll itself is `MathLoopUnrollVisitor`
(`src/flow/math/visitors/mathLoopUnroll.ts`), a transform that runs
FIRST in the transform pipeline — the copies have to go through the
same passes as the rest of the AST. The loop's ORIGINAL body becomes
the LAST iteration (the user's handle points at it, so it can't be
replaced), and the earlier iterations are copies chained in front of it.

Two things about a loop's body:

- **A `_.return` inside a loop is refused** — the body runs once per
  iteration, and the iterations after the return have no value. There
  is no `break` either: the condition is the only way out.
- **A branch inside a loop body** becomes a CONDITIONAL update: the
  chain advances only when the condition holds, and the branch
  compiles to MC's `conditional` provider — the same shape the branch
  compiler uses for a branch's value. A branch can't stay a branch
  structure: a branch structure owns the block's result, and a loop
  has many. A `switch` inside a loop body works the same way — its
  cases (static, condition, default) become a nest of conditionals.

The loop cap is `MAX_LOOP_ITERATIONS = 100` in `mathLoopAnalysis.ts`.
`MathLoopNode` no longer carries a separate `MAX_UNROLL_COUNT` knob; the
analysis is the single source of truth.

### Math DSL — Input Sharing, Plans & Visitor Pipeline

**Input bindings and shape keys.** Every invocation constructs a
`MathInputBinding` (`src/flow/math/input.ts`) via `bindMathInputs`:

- owns a probe `MathFrame` and builds rebound handles/start nodes through
  `handleFromInput` (real AST nodes, not a raw-input key)
- computes `shapeKey` by joining each input node's `getInputShapeKey()`
- `StorageRefNode` → `storage:<kind>`, `ScoreboardRefNode` → `score:<kind>`,
  `LiteralNode` → `literal:<kind>:<value>`, complex expressions →
  `complex:<getStructuralKey()>`

Data-point and score keys intentionally do **not** include the concrete
data point path or score target/objective — two invocations with the same
input *kinds*, literal values, and expression shape share an AST even when
they pass different data points or scores. Data point vs score remains
distinct (different number types), as do integer vs float kinds and literal
values (constant folding depends on the literal value).

The AST cache (`MathFunctionAstCache.nodesByShape`) keeps one
`MathFunctionNode` per shape key. On a cache hit the cached AST keeps its
original root frame and input nodes; the new binding stays call-local. Input
nodes are marked with `inputSlot` so structural keys identify symbolic input
positions rather than concrete data point addresses. `toProvider` rebinds
the cached AST's input nodes to its own concrete addresses via
`applyInputBinding`.

**Shared invocations.** `MathInvocationNode.bridgeCount` tracks how many
bridges use an AST. When a function is shared (`bridgeCount > 1` or its host
group has multiple bridges), each shared invocation copies its caller input
into the math block's own shared input storage (`getSharedInputStorage`) or
shared input score (`getSharedInputScore`), and `applySharedInputs` points
the AST input nodes at those shared addresses. No invocation's caller data
point leaks into a shared AST. A slight extra copy is accepted when the
compiler determines an AST is shared.

**Bridge grouping and plans.** `groupBridgesByInputShape` groups bridges in
each host MCFunction by `bridge.inputShapeKey`. Every `MathFunctionNode` in a
group gets a full `planMathFunction` plan (scalar chain or record fields).
Plans are memoized per node in `MathFunctionNode.plans` keyed by shape key,
so re-compiling the same AST from another host MCFunction reuses analysis
and provider compilation. Providers are queued on
`fn.providersToRegister` and deduped by name.

**Visitor pipeline.** Transforms run in order: loop unroll → flatten chains
→ algebraic simplification → numeric coalescing → constant folding, then
analyses (`chain`, `chainReachability`, `returnHandle`).
`runDefaultMathVisitors` guards with `MathFunctionNode.isPrepared`.

- `MathVisitor` distinguishes **replacement** transforms (`visitChildren`,
  `rebuild`) from **in-place** transforms (`visitChildrenInPlace`,
  `visitBodyInPlace`, `mapChildrenInPlace`). In-place is used where node
  identity matters (handles/return snapshots).
- `run()` brackets `execute()` with `onStart`/`onEnd` (with try/finally),
  matching `MathAnalysisVisitor`. The runner caches `visit()` results and
  centrally reconciles orphaned/created nodes.
- `NumericCoalescingVisitor` recurses explicitly and does not need to claim
  wrapped operands; its conversions are claimed by the runner.
- `ConstantFoldingVisitor` rewires folded record return fields back into
  `MathReturnNode.value`; `recordConstantResult` is top-level only (branch
  record constants fold directly into the returned literal).
- Return snapshots are validated at the `_.return(...)` call site via
  `validateMathReturnValue` (shape/fields/value checks) and again by
  `validateMathReturns(fn)` at AST build as a safety net; multiple top-level
  returns and returns inside loops are rejected.

### Generated Types System

The `src/arguments/generated/` directory contains auto-generated TypeScript definitions from [vanilla-mcdoc](https://github.com/SpyglassMC/vanilla-mcdoc) & [mcmeta](https://github.com/misode/mcmeta).

#### Three-Tier Type System

1. **Registry Types** (`_registry/`): Exhaustive enums for all Minecraft resources (ITEMS, BLOCKS, ENTITY_TYPES, etc.)
2. **Dispatcher Types** (`_dispatcher/`): Multi-dispatch for polymorphic features
3. **Built-in Types** (`_builtin/`): Fundamental structures (block states, custom data)

#### Using Generated Types

Import the `Registry` type and access specific registries using bracket notation:

```typescript
import type { Registry } from 'sandstone/arguments/generated/registry'

type Item = Registry['minecraft:item']
type EntityType = Registry['minecraft:entity_type']
type Block = Registry['minecraft:block']
```

#### TypeScript Complexity Limits (TS2859)

The generated types include very large union types (e.g., `McdocBlockStatesDispatcherMap` has ~1200 entries). These can trigger TypeScript error TS2859: "Excessive complexity comparing types".

**How it happens:** TypeScript has built-in complexity limits to prevent the compiler from hanging. When a file imports types from another module that uses complex generics with large unions, TypeScript must evaluate all those types during type-checking. If multiple modules in the import chain use these types, the complexity compounds.

**Prevention strategies:**

1. **Avoid cross-module type imports for complex generics** - If a type like `ParseBlockState<T>` is only used locally, define it in that file rather than importing from another module (e.g., commands).

2. **Inline simple utility types** - Types like `ParseLiteral` or `ParseBlockState` are simple and can be duplicated where needed rather than imported through a chain that triggers full module evaluation.

3. **Break import chains** - If `flow/Flow.ts` imports from `commands/setblock.ts`, and `pack/pack.ts` imports from both, TypeScript evaluates all complex types in both modules. Moving shared types to a common location or inlining them breaks this chain.

**Example fix:** Instead of:
```typescript
// Flow.ts
import type { BlockStatic, ParseBlockState } from 'sandstone/commands/implementations/block/setblock'
```

Inline the types directly:
```typescript
// Flow.ts
type ParseBlockState<T> = { [K in keyof T]: ParseLiteral<T[K]> }
type BlockStatic = NamespacedLiteralUnion<Exclude<keyof SymbolMcdocBlockStates, keyof SymbolBlock>>
```

This prevents TypeScript from evaluating the entire setblock module (with its complex block state generics) when type-checking Flow.ts.

### SNBT Numeric Suffixes

MC's SNBT accepts an optional explicit type suffix on every numeric literal. Sandstone emits **all** of them — the NBT wrapper you pick is byte-visible in the generated command:

| Value | Emits | Notes |
|-------|-------|-------|
| raw number | `11d` | double |
| `NBT.int(11)` | `11i` | **`i` suffix for int — valid MC SNBT** |
| `NBT.float(11)` | `11f` | float |
| `NBT.double(11)` | `11d` | double |
| `NBT.byte(11)` | `11b` | byte |
| `NBT.short(11)` | `11s` | short |
| `NBT.long(11)` | `11l` | long |

The `i` suffix for ints was added to MC a while back — it is **not** a Sandstone invention and **not** a bug. Don't "fix" `11i` back to a bare `11`, and don't assume MC rejects it.

Two consequences to keep in mind:

- **Sandstone's own SNBT parser must accept every suffix it emits.** `src/variables/nbt/grammar.ts` is a hand-maintained nearley grammar (there is no `.ne` source in the repo — edit the checked-in `grammar.ts` directly). It has a `typedInt` rule for the `i` / `I` suffix, alongside `typedByte` (`b`), `typedShort` (`s`), `typedLong` (`l`), `typedFloat` (`f` / `d`). If you add a new NBT primitive, add the matching grammar rule AND the `parseExpression` case in `src/variables/nbt/parser.ts` — otherwise `NBT.parse` can't read back what Sandstone wrote.
- **A suffix-less number gets its type from its value, like MC's parser.** `NBT.parse('11')` yields an int (`11i`), `NBT.parse('2.5')` a float (`2.5f`). The rules live in `inferNumericType` (`src/variables/nbt/parser.ts`): a whole number is an `int` when it fits in int32, else a `long`; a fractional number is a `float` while its magnitude stays within `±16 777 216` (2²⁴ — the range a float32 holds without losing integer precision), else a `double`. An explicit suffix always wins over the inferred type.

### Command Implementation

Commands are implemented in `src/commands/implementations/` organized by category (block, entity, player, server, world).

#### File Structure

Each command file contains:
1. **CommandNode class**: Extends `CommandNode`, sets `command` property to the Minecraft command name
2. **Command class**: Extends `CommandArguments`, implements the command's methods
3. **Subcommand classes** (if needed): For chained command syntax

```typescript
// Example: src/commands/implementations/server/stopwatch.ts
import type { Macroable } from 'sandstone/core'
import { CommandNode } from 'sandstone/core/nodes'
import { CommandArguments, FinalCommandOutput } from '../../helpers'

export class StopwatchCommandNode extends CommandNode {
  command = 'stopwatch' as const
}

export class StopwatchCommand<MACRO extends boolean> extends CommandArguments {
  protected NodeType = StopwatchCommandNode

  create = (id: Macroable<NamespacedString, MACRO>): FinalCommandOutput =>
    this.finalCommand(['create', id])

  query = (id: Macroable<NamespacedString, MACRO>, scale: Macroable<number, MACRO>): FinalCommandOutput =>
    this.finalCommand(['query', id, scale])
}
```

#### Command Method Patterns

- **`finalCommand(args)`**: Terminal command, returns `FinalCommandOutput`
- **`subCommand(args, NextClass, executable)`**: Returns another command class for chaining

#### Subcommand Classes

When a command has chained syntax (e.g., `rotate <target> facing <location>`), create a subcommand class:

```typescript
export class RotateCommand<MACRO extends boolean> extends CommandArguments {
  protected NodeType = RotateCommandNode

  rotate<T extends string>(target, rotation): FinalCommandOutput
  rotate<T extends string>(target): RotateFacingArguments<MACRO>  // Returns subcommand

  rotate<T extends string>(target, rotation?) {
    if (rotation !== undefined) {
      return this.finalCommand([targetParser(target), coordinatesParser(rotation)])
    }
    return this.subCommand([targetParser(target)], RotateFacingArguments<MACRO>, false)
  }
}

// IMPORTANT: Subcommand classes MUST be exported to avoid TypeScript errors
export class RotateFacingArguments<MACRO extends boolean> extends CommandArguments {
  facing = (location): FinalCommandOutput => this.finalCommand(['facing', coordinatesParser(location)])
  facingEntity = (entity, anchor?): FinalCommandOutput => this.finalCommand(['facing', 'entity', targetParser(entity), anchor])
}
```

#### Registration (3 Steps)

**1. Export from `implementations/index.ts`:**
```typescript
export * from './server/stopwatch'
```

**2. Add to `commands.ts`:**
```typescript
// Import
import { StopwatchCommand } from './implementations'

// Add getter in SandstoneCommands class (alphabetical order)
get stopwatch() {
  return new StopwatchCommand<MACRO>(this.sandstonePack)
}
```

**Getter patterns:**
- Multiple methods → `new CommandClass<MACRO>(this.sandstonePack)`
- Single entry method → `bind(this.sandstonePack, CommandClass, 'methodName') as CommandClass<MACRO>['methodName']`

**3. Export from `src/index.ts`:**
```typescript
export const {
  // ... other commands (alphabetical)
  stopwatch,
  // ...
} = commandsProxy
```

#### Common Argument Types

```typescript
import type {
  Coordinates,                    // [x, y, z] position
  Rotation,                       // [yaw, pitch] rotation
  SingleEntityArgument,           // Single entity selector
  MultipleEntitiesArgument,       // Multiple entities selector
  MultiplePlayersArgument,        // Multiple players selector
} from 'sandstone/arguments'

import type { Macroable } from 'sandstone/core'  // Wraps types for macro support
```

#### Argument Parsers

Use parsers from `sandstone/variables/parsers` for complex arguments:
- `targetParser(target)` - Entity selectors
- `coordinatesParser(coords)` - Coordinates and rotations
- `nbtStringifier(nbt)` - NBT objects to SNBT strings

#### JSDoc Style

```typescript
/**
 * Brief description of the command.
 *
 * Additional details about behavior.
 *
 * @see https://minecraft.wiki/w/Commands/commandname
 */
export class CommandNameCommand<MACRO extends boolean> extends CommandArguments {
  /**
   * Method description.
   *
   * @param paramName Description of parameter.
   */
  methodName = (paramName: Type): FinalCommandOutput => ...
}

## Tests

### Running

```bash
bun test                                  # full suite; failing snapshots preserve the file
bun run test:update-snapshots             # UPDATE_SIGNATURES=1 + bun's --update-snapshots; failing snapshots write through and tests pass
```

No `test` script in `package.json` — invoke `bun test` directly.

### `tests/types/signatures.test.ts` — snapshot + no-any/unknown + missing-export detector

One sub-test per export on the root `sandstone` import path. Each sub-test
queries the native TS LSP (`tsc --lsp --stdio` via
`scripts/resolve-type-lib.ts`) for the export's hover signature AND its
`textDocument/definition` location, runs an optional `web-tree-sitter`
typescript pass for token-level kind info, and writes the result into
`tests/__snapshots__/signatures.json`.

The test catches three classes of regression:

- **Hover drift** — the LSP hover signature for an export changes.
- **Definition drift** — the file the LSP reports for an export changes
  (via the source-map redirects emitted by the library builder).
- **`.d.ts` definition** — an export's definition points at a `.d.ts`
  file (synthetic barrel or bundled d.ts) instead of a real `.ts` source.
  Catches builder/source-map regressions before they ship.

### `tests/__snapshots__/signatures.json` — user-editable only

`tests/types/signatures.test.ts` writes this file on every run (auto-rewriting
from observed LSP hover signatures) and uses each entry's `anyAllowed: boolean`
flag to decide whether `any`/`unknown` in a type is OK.

**Claude must never personally edit this file.** Reasons:

- The test auto-writes it from observed state, so any manual edit gets
  overwritten on the next run anyway.
- Flipping `anyAllowed: true` is the user's call — they decide which
  intentional `any`/`unknown` usages are acceptable; Claude doesn't.
- When the test fails because an export contains `any`/`unknown` without
  `anyAllowed: true`, surface the failing export to the user. Do **not**
  flip the flag yourself, do not delete the entry, do not edit the
  signature field.

If the user asks Claude to update the snapshot (e.g. they reviewed the diff
and accept the new signatures), they'll do it themselves or explicitly
delegate the edit. Default behavior on test failure: report and wait.

**Missing-export failures are not Claude's call to silence.** The test emits a
`missing export: <name>` failure when a snapshot entry has no corresponding
export in `listExports('sandstone')`. This signal means one of three things,
and Claude must decide **none** of them:

1. **Library builder bug** — the export was lost during the bundling
   pipeline (subpath bundle dropped it, declaration emit missed it).
   Investigate via `scripts/plugins/bundle-declarations/`; don't delete the
   snapshot entry.
2. **Library oversight** — the source change removed an export nobody
   intended to remove. Fix the source; don't delete the snapshot entry.
3. **Intentional removal** — the user decided the export should go away.
   The user deletes the entry themselves; Claude doesn't.

Claude's job on a missing-export failure: report the missing name, stop,
wait for the user to investigate. Do **not** delete the entry from the
snapshot, do not add a `--force` / `--ignore-missing` escape hatch to the
test, do not "fix" the failure by removing the assertion.

### Native LSP backend (`scripts/resolve-type-lib.ts`)

The hover/parts/definition machinery in this script runs against the native
TypeScript 7 Go-based LSP, NOT the legacy in-process TS LanguageService.

Why: the legacy `ts.LanguageService` was ~59s for the full sandstone
signature scan and ~3.6 GB peak RSS; the native LSP is ~7s and ~450 MB
(8× faster, 8× less memory). `tsc --lsp --stdio` is the binary path
(it lives at `node_modules/@typescript/typescript-linux-x64/lib/tsc` on
Linux; the JS wrapper at `node_modules/.bin/tsc` is the wrong one — don't
use it for the LSP).

The lib is hybrid: it uses `@typescript/typescript6` for in-process AST
walks (the host file is tiny, parsing it in-process avoids a round-trip
and lets us find the position of the imported name without an LSP
`textDocument/documentSymbol` call). Everything else — hover, definition,
the project tsconfig — goes through tsgo.

Two things to know when working on this lib:

1. **The LSP returns 0-based lines and 0-based columns per the LSP spec.**
   The test log adds `+1` to both when printing, so the displayed
   `path:line:col` matches the editor's 1-based row numbering for
   ctrl+click navigation.
2. **`textDocument/definition` is truncated** for symbols with 7+
   overloads (TS-server cap, not fixable from the client). The IDE shows
   the same `// +N more overloads` line — confirmed by the user in-editor.
