# Named-import audit: pi-hashline-prime vs Prime Agent 0.8.1

HOST = `/home/zhafron/.local/share/fnm/node-versions/v22.23.1/installation/lib/node_modules/prime-agent`

Every `@earendil-works/*` import in the package was extracted, type-only specifiers were
discarded (erased by the jiti TS transform), and each remaining VALUE binding was resolved
against the live host module object.

`@earendil-works/pi-coding-agent` is aliased to `HOST/dist/index.js`
(`HOST/dist/core/extensions/loader.js:41`), `@earendil-works/pi-tui` to the host's own copy
(`loader.js:43`).

## Value bindings

| Specifier | Binding | Host 0.8.1 | Used at (fork paths) |
|---|---|---|---|
| pi-coding-agent | `DEFAULT_MAX_BYTES` | number (51200) | index.ts:2, src/grep.ts:2, src/read.ts:3, src/replace-diff.ts:2 |
| pi-coding-agent | `DEFAULT_MAX_LINES` | number (2000) | index.ts:2, src/grep.ts:2, src/read.ts:4 |
| pi-coding-agent | `createReadTool` | **ABSENT** | src/read.ts (upstream src/read.ts:3, call at :204) |
| pi-coding-agent | `formatSize` | function | src/grep.ts:2, src/read.ts:4, src/replace-diff.ts:2 |
| pi-coding-agent | `keyHint` | function | src/replace-render.ts:2 |
| pi-coding-agent | `truncateHead` | function | src/read.ts:5 |
| pi-coding-agent | `withFileMutationQueue` | function | src/insert.ts:2, src/replace.ts:5, src/replace-undo.ts:3 |
| pi-tui | `Markdown` | function | src/replace-render.ts:1 |
| pi-tui | `Text` | function | src/replace-render.ts:1 |

**Total absent value bindings: 1 (`createReadTool`).** Fixed in this fork.

## Type-only bindings (erased, cannot fail at runtime)

`ExtensionAPI` (index.ts:1, src/grep.ts:1, src/insert.ts:1, src/read.ts:1, src/replace.ts:1-4,
src/replace-undo.ts:2), `ToolDefinition` (src/insert.ts:1, src/replace.ts:1-4),
`TruncationResult` (src/grep.ts:2, src/read.ts:8), `Theme` (src/replace-render.ts:2).

## Dynamic imports

Only two, neither `@earendil-works`: `src/hash-store.ts:39` `await import("bun:sqlite")`
(guarded by `process.versions.bun` at :37) and `src/hash-store.ts:60`
`await import("node:sqlite")`. The node branch is the one taken here.

## Bare-specifier dependency resolution from an absolute entrypoint

| Specifier | Source when jiti loads `/home/zhafron/Projects/pi-hashline-prime/index.ts` |
|---|---|
| `typebox`, `typebox/compile`, `typebox/value` | host jiti alias (`loader.js:52-54`) |
| `@earendil-works/*` | host jiti alias (`loader.js:41-51`) |
| `diff`, `file-type`, `xxhash-wasm` | **vendored** in `pi-hashline-prime/node_modules` |
| `child_process`, `crypto`, `fs`, `fs/promises`, `os`, `path`, `node:sqlite` | node builtins |

`src/image-attach.ts`, added by this fork for inline image attachment, imports only node
builtins (`child_process`, `fs/promises`, `os`, `path`). It adds no npm dependency and
nothing new to vendor. Downscaling shells out to a Python interpreter with Pillow, which is
optional: when none is found the tool degrades to its text result.

Proven load-bearing: with `node_modules/` moved aside, `loadExtensions()` returns
`Failed to load extension: Cannot find module 'xxhash-wasm'` and registers zero tools.
With it in place, `errors: []` and all five tools register.
