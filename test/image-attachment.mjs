import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "/home/zhafron/.local/share/fnm/node-versions/v22.23.1/installation/lib/node_modules/prime-agent";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FORK_ROOT = path.resolve(HERE, "..");
const FIXTURES = path.join(HERE, "fixtures");
const LOGO = "/home/zhafron/Projects/prime-background-tasks/logo.png";
const HOST_SKILL = path.join(HOST, "dist/skills/attach-image/src/attach_image/attach_image.py");

const hostRequire = createRequire(path.join(HOST, "dist/core/extensions/loader.js"));
const jitiRoot = path.dirname(hostRequire.resolve("jiti/package.json"));
const { createJiti } = await import(path.join(jitiRoot, "lib", "jiti-static.mjs"));
const jiti = createJiti(path.join(FORK_ROOT, "index.ts"), {
  moduleCache: false,
  alias: {
    "@earendil-works/pi-coding-agent": path.join(HOST, "dist/index.js"),
    typebox: hostRequire.resolve("typebox"),
  },
});
const m = await jiti.import(path.join(FORK_ROOT, "src", "image-attach.ts"));

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push(["PASS", name, ""]);
  } catch (err) {
    results.push(["FAIL", name, err instanceof Error ? err.message : String(err)]);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    results.push(["PASS", name, ""]);
  } catch (err) {
    results.push(["FAIL", name, err instanceof Error ? err.message : String(err)]);
  }
}

const DIMENSION_CASES = [
  ["probe.png", "image/png", 37, 53],
  ["probe.jpeg", "image/jpeg", 41, 29],
  ["probe.gif", "image/gif", 23, 71],
  ["probe.bmp", "image/bmp", 19, 13],
  ["probe.webp", "image/webp", 61, 17],
  ["flat-huge.png", "image/png", 4000, 4000],
];
for (const [file, mime, width, height] of DIMENSION_CASES) {
  check(`dimensions parsed from ${file} header (${width}x${height})`, () => {
    const dims = m.imageDimensions(fs.readFileSync(path.join(FIXTURES, file)), mime);
    assert.deepEqual(dims, { width, height });
  });
}
check("dimensions parsed from the real logo.png (512x512)", () => {
  assert.deepEqual(m.imageDimensions(fs.readFileSync(LOGO), "image/png"), { width: 512, height: 512 });
});
check("dimensions return undefined on truncated or foreign bytes instead of throwing", () => {
  assert.equal(m.imageDimensions(Buffer.alloc(4), "image/png"), undefined);
  assert.equal(m.imageDimensions(Buffer.from("not an image at all, really"), "image/jpeg"), undefined);
  assert.equal(m.imageDimensions(fs.readFileSync(LOGO), "image/tiff"), undefined);
  assert.equal(m.imageDimensions(fs.readFileSync(LOGO).subarray(0, 12), "image/png"), undefined);
});
check("base64Chars matches the host skill's _base64_chars formula", () => {
  for (const n of [0, 1, 2, 3, 4, 100, 112213, 999_999]) {
    assert.equal(m.base64Chars(n), Math.floor((n + 2) / 3) * 4, `n=${n}`);
  }
  assert.equal(m.base64Chars(112213), fs.readFileSync(LOGO).toString("base64").length);
});
check("caps are pinned to the host attach_image skill's own constants", () => {
  const py = fs.readFileSync(HOST_SKILL, "utf-8");
  const constant = (name) => Number(new RegExp(`^${name} = ([0-9_]+)$`, "m").exec(py)[1].replace(/_/g, ""));
  assert.equal(m.MAX_ATTACHMENT_DATA_CHARS, constant("_MAX_ATTACHMENT_DATA_CHARS"));
  assert.equal(m.MAX_ATTACHMENT_DIMENSION, constant("_MAX_ATTACHMENT_DIMENSION"));
  assert.equal(m.MAX_SOURCE_IMAGE_BYTES, constant("_MAX_SOURCE_IMAGE_BYTES"));
});
check("modelAcceptsImages requires an explicit image input entry", () => {
  assert.equal(m.modelAcceptsImages({ input: ["text", "image"] }), true);
  assert.equal(m.modelAcceptsImages({ input: ["image"] }), true);
  assert.equal(m.modelAcceptsImages({ input: ["text"] }), false);
  assert.equal(m.modelAcceptsImages({ input: [] }), false);
  assert.equal(m.modelAcceptsImages({}), false);
  assert.equal(m.modelAcceptsImages(undefined), false);
  assert.equal(m.modelAcceptsImages(null), false);
  assert.equal(m.modelAcceptsImages({ input: "image" }), false);
});

const logoBytes = fs.readFileSync(LOGO);
let passthrough;
await checkAsync("PASS-THROUGH: a small in-bounds image is attached byte-identical", async () => {
  passthrough = await m.buildImageAttachment(LOGO, "image/png", logoBytes.length);
  assert.equal(passthrough.ok, true, passthrough.reason);
  assert.equal(passthrough.mimeType, "image/png");
  assert.ok(Buffer.from(passthrough.data, "base64").equals(logoBytes));
  assert.ok(passthrough.dataChars <= m.MAX_ATTACHMENT_DATA_CHARS);
});

const HUGE = path.join(FIXTURES, "flat-huge.png");
let resized;
await checkAsync("DOWNSCALE: an over-dimension image is re-encoded to a bounded JPEG", async () => {
  resized = await m.buildImageAttachment(HUGE, "image/png", fs.statSync(HUGE).size);
  assert.equal(resized.ok, true, resized.reason);
  assert.equal(resized.mimeType, "image/jpeg");
  assert.ok(resized.dataChars <= m.MAX_ATTACHMENT_DATA_CHARS);
  const decoded = Buffer.from(resized.data, "base64");
  const dims = m.imageDimensions(decoded, "image/jpeg");
  assert.deepEqual(dims, { width: 1200, height: 1200 });
  assert.ok(Math.max(dims.width, dims.height) <= m.MAX_ATTACHMENT_DIMENSION);
});
check("NEGATIVE CONTROL: the byte-identical assertion FAILS for the downscaled image", () => {
  let held = true;
  try {
    assert.ok(Buffer.from(resized.data, "base64").equals(fs.readFileSync(HUGE)));
  } catch {
    held = false;
  }
  assert.equal(held, false, "the over-dimension image was passed through unmodified");
});

await checkAsync("DEGRADE: resizeWithPython with no usable interpreter returns a reason, does not throw", async () => {
  const outcome = await m.resizeWithPython(HUGE, undefined, ["/nonexistent/python-that-is-not-here"]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /no Python interpreter with Pillow/);
});
await checkAsync("DEGRADE: resizeWithPython rejects an interpreter without Pillow, does not throw", async () => {
  const outcome = await m.resizeWithPython(HUGE, undefined, ["/bin/false", "/bin/true"]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /no Python interpreter with Pillow/);
});
await checkAsync("DEGRADE: a resize failure propagates as an ok:false reason", async () => {
  const outcome = await m.buildImageAttachment(HUGE, "image/png", fs.statSync(HUGE).size, undefined, () =>
    m.resizeWithPython(HUGE, undefined, ["/nonexistent/python-that-is-not-here"]),
  );
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /no Python interpreter with Pillow/);
});
await checkAsync("DEGRADE: an unreadable path returns a reason, does not throw", async () => {
  const outcome = await m.buildImageAttachment(path.join(FIXTURES, "definitely-absent.png"), "image/png", 100);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /could not be read/);
});
await checkAsync("DEGRADE: a source above the 20MB limit returns a reason, does not throw", async () => {
  const outcome = await m.buildImageAttachment(LOGO, "image/png", m.MAX_SOURCE_IMAGE_BYTES + 1);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /above the 20MB source limit/);
});
await checkAsync("DEGRADE: unparseable dimensions route to resize rather than emitting an unbounded image", async () => {
  const broken = path.join(FIXTURES, "broken-header.png");
  fs.writeFileSync(broken, Buffer.concat([logoBytes.subarray(0, 12), Buffer.from("XXXX"), logoBytes.subarray(16)]));
  let sawResize = false;
  const outcome = await m.buildImageAttachment(broken, "image/png", fs.statSync(broken).size, undefined, async () => {
    sawResize = true;
    return { ok: false, reason: "harness stub" };
  });
  fs.rmSync(broken, { force: true });
  assert.equal(sawResize, true, "an image with unparseable dimensions was passed through unchecked");
  assert.equal(outcome.ok, false);
});

for (const [status, name, detail] of results) {
  console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ""}`);
}
const failures = results.filter((r) => r[0] === "FAIL");
console.log(`\n${results.length - failures.length}/${results.length} passed`);
if (passthrough && passthrough.ok) console.log(`passthrough: ${passthrough.mimeType} ${passthrough.dataChars} chars`);
if (resized && resized.ok) console.log(`downscaled:  ${resized.mimeType} ${resized.dataChars} chars | ${resized.note}`);
process.exit(failures.length === 0 ? 0 : 1);
