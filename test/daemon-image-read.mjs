import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "/home/zhafron/.local/share/fnm/node-versions/v22.23.1/installation/lib/node_modules/prime-agent";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FORK_ROOT = path.resolve(HERE, "..");
const FORK_ENTRY = path.join(FORK_ROOT, "index.ts");
const FORK_READ = path.join(FORK_ROOT, "src", "read.ts");
const UPSTREAM_ENTRY = "/home/zhafron/.prime/agent/npm/node_modules/pi-hashline-edit-pro/index.ts";
const IMAGE_FIXTURE = "/home/zhafron/Projects/prime-background-tasks/logo.png";
const CWD = "/home/zhafron";

const hostRequire = createRequire(path.join(HOST, "dist/core/extensions/loader.js"));
const { loadExtensions } = await import(path.join(HOST, "dist/core/extensions/loader.js"));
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
    runtime: {
      session,
      setRuntimeEnvScope: noop,
      setSubagentRuntimeHost: noop,
      setRebindSession: noop,
    },
  };
  await bindActiveSessionState(state, { broadcast: noop, shutdown: noop });
  assert.ok(captured, "daemon binding did not produce a uiContext");
  return captured;
}

const VISION_MODEL = { id: "harness-vision", input: ["text", "image"] };
const TEXT_ONLY_MODEL = { id: "harness-text-only", input: ["text"] };

function makeCtx(ui, model = VISION_MODEL) {
  return {
    ui,
    hasUI: true,
    cwd: CWD,
    sessionManager: {},
    modelRegistry: {},
    model,
    isIdle: () => true,
    signal: undefined,
    abort: () => {},
    hasPendingMessages: () => false,
    shutdown: () => {},
    getContextUsage: () => undefined,
    compact: () => {},
    getSystemPrompt: () => "",
  };
}

async function loadTools(entry) {
  const { extensions, errors } = await loadExtensions([entry], CWD);
  return { extension: extensions[0], errors };
}

async function importForkModule(file) {
  const jitiRoot = path.dirname(hostRequire.resolve("jiti/package.json"));
  const { createJiti } = await import(path.join(jitiRoot, "lib", "jiti-static.mjs"));
  const hostIndex = path.join(HOST, "dist/index.js");
  const jiti = createJiti(import.meta.url, {
    moduleCache: false,
    alias: {
      "@earendil-works/pi-coding-agent": hostIndex,
      typebox: hostRequire.resolve("typebox"),
      "typebox/compile": hostRequire.resolve("typebox/compile"),
      "typebox/value": hostRequire.resolve("typebox/value"),
    },
  });
  return jiti.import(file);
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
const customResult = await ui.custom(() => "never invoked");
check("harness drives the REAL daemon UI shim (ui.custom resolves undefined)", () => {
  assert.equal(customResult, undefined);
  assert.equal(ui.getEditorText(), "");
});

const ctx = makeCtx(ui);

const fork = await loadTools(FORK_ENTRY);
check("fork loads from an absolute path outside the managed npm root, no errors", () => {
  assert.deepEqual(fork.errors, [], JSON.stringify(fork.errors));
  assert.ok(fork.extension, "no extension returned");
});
check("fork registers all five tools", () => {
  const names = [...fork.extension.tools.keys()].sort();
  assert.deepEqual(names, ["grep", "insert", "read", "replace", "undo_last_change"]);
});

const forkRead = fork.extension.tools.get("read").definition;

let forkImageResult;
let forkImageError;
try {
  forkImageResult = await forkRead.execute("harness-1", { path: IMAGE_FIXTURE }, undefined, undefined, ctx);
} catch (err) {
  forkImageError = err;
}

check("DECISIVE: fork read on a real PNG does not throw", () => {
  assert.equal(forkImageError, undefined, `threw: ${forkImageError && forkImageError.message}`);
});
check("DECISIVE: fork read on a real PNG returns an ImageContent block", () => {
  const image = forkImageResult.content.find((c) => c.type === "image");
  assert.ok(image, `no image block in ${JSON.stringify(forkImageResult.content.map((c) => c.type))}`);
  assert.equal(image.mimeType, "image/png");
  assert.equal(typeof image.data, "string");
});
check("DECISIVE: attached base64 decodes back to a valid PNG with real dimensions", () => {
  const image = forkImageResult.content.find((c) => c.type === "image");
  const decoded = Buffer.from(image.data, "base64");
  assert.ok(decoded.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "not a PNG");
  assert.equal(decoded.toString("latin1", 12, 16), "IHDR");
  assert.equal(decoded.readUInt32BE(16), 512);
  assert.equal(decoded.readUInt32BE(20), 512);
  assert.ok(decoded.equals(fs.readFileSync(IMAGE_FIXTURE)), "attached bytes differ from the file on disk");
});
check("DECISIVE: attached payload is under the 350000-char cap", () => {
  const image = forkImageResult.content.find((c) => c.type === "image");
  assert.ok(image.data.length <= 350_000, `payload is ${image.data.length} chars`);
  assert.equal(forkImageResult.details.attachmentChars, image.data.length);
});
check("image result still carries a text block naming size and absolute path", () => {
  const text = forkImageResult.content.find((c) => c.type === "text");
  assert.ok(text, "no text block");
  assert.match(text.text, /\d+(\.\d+)?\s?(B|KB|MB|GB)/i, `missing byte size in: ${text.text}`);
  assert.ok(text.text.includes(IMAGE_FIXTURE), "missing absolute path");
});
check("image details mark inlineImageSupported true", () => {
  assert.equal(forkImageResult.details.inlineImageSupported, true);
  assert.equal(forkImageResult.details.fileKind, "image");
  assert.equal(forkImageResult.details.mimeType, "image/png");
  assert.ok(forkImageResult.details.bytes > 0);
});

const ctxTextOnly = makeCtx(ui, TEXT_ONLY_MODEL);
let textOnlyResult;
let textOnlyError;
try {
  textOnlyResult = await forkRead.execute("harness-4", { path: IMAGE_FIXTURE }, undefined, undefined, ctxTextOnly);
} catch (err) {
  textOnlyError = err;
}
check("DEGRADE: non-vision model gets the text result, no image block, no throw", () => {
  assert.equal(textOnlyError, undefined, `threw: ${textOnlyError && textOnlyError.message}`);
  assert.equal(textOnlyResult.content.length, 1);
  assert.equal(textOnlyResult.content[0].type, "text");
  assert.match(textOnlyResult.content[0].text, /UNAVAILABLE/);
  assert.match(textOnlyResult.content[0].text, /attach_image/);
  assert.equal(textOnlyResult.details.inlineImageSupported, false);
  assert.match(textOnlyResult.details.reason, /does not accept image input/);
});
check("NEGATIVE CONTROL: the image assertion FAILS on the non-vision path, so it is not vacuous", () => {
  let held = true;
  try {
    assert.ok(textOnlyResult.content.find((c) => c.type === "image"));
  } catch {
    held = false;
  }
  assert.equal(held, false, "an image block appeared even for a text-only model");
});

const OVERSIZED = path.join(os.tmpdir(), "pi-hashline-prime-oversized.png");
fs.writeFileSync(OVERSIZED, Buffer.concat([fs.readFileSync(IMAGE_FIXTURE), Buffer.alloc(21_000_000)]));
let oversizedResult;
let oversizedError;
try {
  oversizedResult = await forkRead.execute("harness-5", { path: OVERSIZED }, undefined, undefined, ctx);
} catch (err) {
  oversizedError = err;
}
fs.rmSync(OVERSIZED, { force: true });
check("DEGRADE: a 21MB image gets the text result, no image block, no throw", () => {
  assert.equal(oversizedError, undefined, `threw: ${oversizedError && oversizedError.message}`);
  assert.equal(oversizedResult.content.length, 1);
  assert.equal(oversizedResult.content[0].type, "text");
  assert.equal(oversizedResult.details.inlineImageSupported, false);
  assert.match(oversizedResult.details.reason, /above the 20MB source limit/);
});

const HUGE_FIXTURE = path.join(FORK_ROOT, "test", "fixtures", "flat-huge.png");
let hugeResult;
let hugeError;
try {
  hugeResult = await forkRead.execute("harness-6", { path: HUGE_FIXTURE }, undefined, undefined, ctx);
} catch (err) {
  hugeError = err;
}
check("DOWNSCALE: a 4000x4000 PNG is attached as a <=1200px JPEG under the cap", () => {
  assert.equal(hugeError, undefined, `threw: ${hugeError && hugeError.message}`);
  const image = hugeResult.content.find((c) => c.type === "image");
  assert.ok(image, "no image block");
  assert.equal(image.mimeType, "image/jpeg");
  const decoded = Buffer.from(image.data, "base64");
  assert.equal(decoded[0], 0xff);
  assert.equal(decoded[1], 0xd8);
  assert.ok(image.data.length <= 350_000, `payload is ${image.data.length} chars`);
  assert.match(hugeResult.details.resizeNote, /original 4000x4000; attached 1200x1200/);
});
check("NEGATIVE CONTROL: downscaling really ran, the source was NOT passed through", () => {
  const image = hugeResult.content.find((c) => c.type === "image");
  const decoded = Buffer.from(image.data, "base64");
  assert.notEqual(decoded.length, fs.statSync(HUGE_FIXTURE).size);
  assert.notEqual(image.mimeType, "image/png");
});

let forkTextResult;
let forkTextError;
try {
  forkTextResult = await forkRead.execute("harness-2", { path: path.join(FORK_ROOT, "NOTICE.md") }, undefined, undefined, ctx);
} catch (err) {
  forkTextError = err;
}
check("regression: fork read still serves text files with hash anchors", () => {
  assert.equal(forkTextError, undefined, `threw: ${forkTextError && forkTextError.message}`);
  assert.match(forkTextResult.content[0].text, /^[0-9A-Za-z]{3}\u2502/m);
});

const readModule = await importForkModule(FORK_READ);
check("probe returns undefined on this host (createReadTool absent)", () => {
  assert.equal(readModule.resolveBuiltinReadFactory(), undefined);
});
check("delegation path intact: probe returns the factory when the export IS a function", () => {
  const fake = (cwd) => ({ execute: async () => ({ content: [], details: {} }) });
  assert.equal(readModule.resolveBuiltinReadFactory({ createReadTool: fake }), fake);
});
check("probe rejects a non-function export instead of calling it", () => {
  assert.equal(readModule.resolveBuiltinReadFactory({ createReadTool: undefined }), undefined);
  assert.equal(readModule.resolveBuiltinReadFactory({ createReadTool: 42 }), undefined);
});

const upstream = await loadTools(UPSTREAM_ENTRY);
check("negative control setup: unfixed upstream loads cleanly too", () => {
  assert.deepEqual(upstream.errors, [], JSON.stringify(upstream.errors));
});
let upstreamImageResult;
let upstreamImageError;
try {
  upstreamImageResult = await upstream.extension.tools
    .get("read")
    .definition.execute("harness-3", { path: IMAGE_FIXTURE }, undefined, undefined, ctx);
} catch (err) {
  upstreamImageError = err;
}
check("NEGATIVE CONTROL: unfixed upstream read on the same PNG THROWS", () => {
  assert.ok(upstreamImageError, `expected a throw, got ${JSON.stringify(upstreamImageResult)}`);
  assert.match(String(upstreamImageError.message), /createReadTool\).? is not a function|createReadTool is not a function/);
});
check("NEGATIVE CONTROL: the decisive assertions FAIL against unfixed code", () => {
  let textHeld = true;
  try {
    assert.equal(upstreamImageResult.content[0].type, "text");
  } catch {
    textHeld = false;
  }
  assert.equal(textHeld, false, "text assertion passed against unfixed code, so it proves nothing");
  let imageHeld = true;
  try {
    assert.ok(upstreamImageResult.content.find((c) => c.type === "image"));
  } catch {
    imageHeld = false;
  }
  assert.equal(imageHeld, false, "image assertion passed against unfixed code, so it proves nothing");
});

for (const [status, name, detail] of results) {
  console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ""}`);
}
const failures = results.filter((r) => r[0] === "FAIL");
console.log(`\n${results.length - failures.length}/${results.length} passed`);
if (upstreamImageError) {
  console.log(`unfixed upstream threw: ${upstreamImageError.message}`);
}
if (forkImageResult) {
  console.log("\n--- fork image tool result ---");
  console.log(forkImageResult.content.map((c) => (c.type === "image" ? `[image ${c.mimeType} ${c.data.length} b64 chars]` : c.text)).join("\n"));
  console.log("details:", JSON.stringify(forkImageResult.details));
}
if (textOnlyResult) {
  console.log("\n--- fork degraded tool result (non-vision model) ---");
  console.log(textOnlyResult.content[0].text);
}
process.exit(failures.length === 0 ? 0 : 1);
