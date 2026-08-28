import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "/home/zhafron/.local/share/fnm/node-versions/v22.23.1/installation/lib/node_modules/prime-agent";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FORK_ROOT = path.resolve(HERE, "..");
const FORK_ENTRY = path.join(FORK_ROOT, "index.ts");
const UPSTREAM_ENTRY = "/home/zhafron/.prime/agent/npm/node_modules/pi-hashline-edit-pro/index.ts";
const FAILING_HASHER = path.join(HERE, "fixtures", "xxhash-wasm-failing.mjs");
const CWD = "/home/zhafron";

const hostRequire = createRequire(path.join(HOST, "dist/core/extensions/loader.js"));
const { createExtensionRuntime, loadExtensionFromFactory } = await import(path.join(HOST, "dist/core/extensions/loader.js"));
const { createEventBus } = await import(path.join(HOST, "dist/core/event-bus.js"));
const { bindActiveSessionState } = await import(path.join(HOST, "dist/modes/daemon/daemon-extension-binding.js"));

async function captureDaemonUiContext() {
  let captured;
  const noop = () => {};
  const session = {
    setExecEnvProvider: noop,
    subscribe: () => noop,
    async bindExtensions(bindings) {
      captured = bindings.uiContext;
    },
  };
  const state = {
    activeSessionId: "harness-session",
    clients: new Set(),
    clientEnv: {},
    runtime: { session, setRuntimeEnvScope: noop, setSubagentRuntimeHost: noop, setRebindSession: noop },
  };
  await bindActiveSessionState(state, { broadcast: noop, shutdown: noop });
  return captured;
}

async function makeJiti(hasherEntry) {
  const jitiRoot = path.dirname(hostRequire.resolve("jiti/package.json"));
  const { createJiti } = await import(path.join(jitiRoot, "lib", "jiti-static.mjs"));
  const alias = {
    "@earendil-works/pi-coding-agent": path.join(HOST, "dist/index.js"),
    "@earendil-works/pi-tui": path.join(HOST, "node_modules/@earendil-works/pi-tui/dist/index.js"),
    typebox: hostRequire.resolve("typebox"),
    "typebox/compile": hostRequire.resolve("typebox/compile"),
    "typebox/value": hostRequire.resolve("typebox/value"),
  };
  if (hasherEntry) {
    alias["xxhash-wasm"] = hasherEntry;
  }
  return createJiti(path.join(FORK_ROOT, "index.ts"), { moduleCache: false, alias });
}

async function runSessionStart(entry, hasherEntry, ui) {
  const jiti = await makeJiti(hasherEntry);
  const factory = await jiti.import(entry, { default: true });
  const runtime = createExtensionRuntime();
  const calls = [];
  runtime.getActiveTools = () => ["read", "replace", "insert", "grep", "undo_last_change", "edit", "bash"];
  runtime.setActiveTools = (names) => calls.push(names);
  const ext = await loadExtensionFromFactory(factory, CWD, createEventBus(), runtime, "<harness>");
  const handlers = ext.handlers.get("session_start") ?? [];
  assert.equal(handlers.length, 1, "expected exactly one session_start handler");
  const ctx = {
    ui,
    hasUI: true,
    cwd: CWD,
    sessionManager: {},
    modelRegistry: {},
    model: undefined,
    isIdle: () => true,
    signal: undefined,
    abort: () => {},
    hasPendingMessages: () => false,
    shutdown: () => {},
    getContextUsage: () => undefined,
    compact: () => {},
    getSystemPrompt: () => "",
  };
  let error;
  try {
    await handlers[0]({ type: "session_start", reason: "startup" }, ctx);
  } catch (err) {
    error = err;
  }
  return { calls, error };
}

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push(["PASS", name, ""]);
  } catch (err) {
    results.push(["FAIL", name, err instanceof Error ? err.message : String(err)]);
  }
}

const ui = await captureDaemonUiContext();

const forkHealthy = await runSessionStart(FORK_ENTRY, undefined, ui);
check("fork with a working hasher still disables the builtin edit tool", () => {
  assert.equal(forkHealthy.error, undefined, `threw: ${forkHealthy.error && forkHealthy.error.message}`);
  assert.equal(forkHealthy.calls.length, 1);
  assert.ok(!forkHealthy.calls[0].includes("edit"), "edit was not removed");
  assert.ok(forkHealthy.calls[0].includes("bash"), "unrelated tools were dropped");
});

const forkBroken = await runSessionStart(FORK_ENTRY, FAILING_HASHER, ui);
check("DECISIVE: fork with a failing hasher leaves the builtin edit tool enabled", () => {
  assert.ok(forkBroken.error, "expected the handler to reject when the hasher fails");
  assert.deepEqual(forkBroken.calls, [], `setActiveTools was called anyway: ${JSON.stringify(forkBroken.calls)}`);
});

const upstreamBroken = await runSessionStart(UPSTREAM_ENTRY, FAILING_HASHER, ui);
check("NEGATIVE CONTROL: unfixed upstream disables edit even when the hasher fails", () => {
  assert.ok(upstreamBroken.error, "expected the handler to reject when the hasher fails");
  assert.equal(upstreamBroken.calls.length, 1, "upstream did not call setActiveTools; the ordering claim is wrong");
  assert.ok(!upstreamBroken.calls[0].includes("edit"), "upstream did not remove edit");
});
check("NEGATIVE CONTROL: the decisive assertion FAILS against unfixed code", () => {
  let held = true;
  try {
    assert.deepEqual(upstreamBroken.calls, []);
  } catch {
    held = false;
  }
  assert.equal(held, false, "decisive assertion passed against unfixed code, so it proves nothing");
});

for (const [status, name, detail] of results) {
  console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ""}`);
}
const failures = results.filter((r) => r[0] === "FAIL");
console.log(`\n${results.length - failures.length}/${results.length} passed`);
console.log(`fork healthy setActiveTools calls: ${JSON.stringify(forkHealthy.calls)}`);
console.log(`fork broken-hasher setActiveTools calls: ${JSON.stringify(forkBroken.calls)}`);
console.log(`upstream broken-hasher setActiveTools calls: ${JSON.stringify(upstreamBroken.calls)}`);
process.exit(failures.length === 0 ? 0 : 1);
