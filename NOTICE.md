# NOTICE

pi-hashline-prime is a private hard fork of **pi-hashline-edit-pro** v2.7.2.

- Original author: pi-hashline-edit-pro contributors
- Original repository: https://github.com/YuGiMob/pi-hashline-edit-pro
- Original license: MIT (see LICENSE, kept byte-identical to upstream:
  sha256 47aab2ce278b3aaabe57ded805dbc4faba6598ed0d1120feab2dd65e8f2f1518)

All upstream copyright and the MIT license terms are retained. This fork is not
published to npm (`"private": true`) and carries no upstream affiliation.

## Why the fork exists

Upstream `src/read.ts` imports `createReadTool` as a value from
`@earendil-works/pi-coding-agent` and calls it for every image file. Prime Agent
0.8.1 aliases that specifier to its own `dist/index.js`, which does not export
`createReadTool`, so the binding is `undefined` and `read` on any PNG, JPEG, GIF
or WebP throws `(0 , _piCodingAgent.createReadTool) is not a function`.

## Changes against upstream 2.7.2

1. `src/read.ts` - namespace import plus `resolveBuiltinReadFactory()`; the image
   branch calls the builtin reader only when the export is a real function.
   Otherwise the fork attaches the image itself as `ImageContent`, and falls back
   to a text tool result naming the mime type, byte size, absolute path and the
   exact reason, pointing at the `attach_image` skill.
2. `src/image-attach.ts` (new) - header-only dimension parsing for PNG, JPEG,
   GIF, BMP and WebP, the payload budget, and the Pillow downscaler.
3. `prompts/read.md`, `prompts/read-guidelines.md` - stop promising
   "Images -> visual attachments" unconditionally; describe attachment plus the
   degradation.
4. `index.ts` - `await initHasher()` now runs before the builtin `edit` tool is
   disabled, so a hasher failure leaves the user with a working editor.
5. `package.json` - renamed, `private: true`, upstream provenance recorded.
6. `node_modules/` - `diff`, `file-type`, `xxhash-wasm` and their transitive
   dependencies are vendored so the fork resolves from an absolute path outside
   the Prime Agent managed npm root. `typebox` and every `@earendil-works/*`
   specifier are supplied by the host loader's jiti alias table
   (`prime-agent/dist/core/extensions/loader.js:41-57`).
7. `README.md` - the image paragraph now describes attachment and degradation.

## Inline image reading

`read` returns the picture, not just a description. `AgentToolResult.content`
accepts `ImageContent` (`pi-agent-core/dist/types.d.ts:296`,
`pi-ai/dist/types.d.ts:115-119`) and every provider family converts it out of a
tool result: `pi-ai/dist/providers/anthropic.js:76-103` (called for `toolResult`
at :911 and :920), `openai-completions.js:811-864`,
`openai-responses-shared.js:154-189`, `google-shared.js:173-198`.

Three of the four gate on `model.input.includes("image")`; Anthropic does not, so
the fork checks vision itself (`modelAcceptsImages`) before emitting an image.

Budget constants are copied from the host's own `attach_image` skill
(`prime-agent/dist/skills/attach-image/src/attach_image/attach_image.py:14-19`,
`:137-191`): 350,000 base64 characters, 1200 px longest edge, 20 MB source limit,
JPEG quality ladder 82/72/60/48/36, 0.75 shrink loop. `test/image-attachment.mjs`
re-reads that file and asserts the numbers still match.

Images inside the budget are attached byte-identical with no subprocess.
Oversized ones are downscaled by `python -c` with Pillow, which the host already
requires for `attach_image`; candidates are
`~/.prime/agent/kernel-venv/bin/python`, `python3`, then `python`. No npm
dependency was added.

Every failure degrades to the text result with a specific reason and never
throws: non-vision or unknown model, source above 20 MB, unreadable file,
unparseable header dimensions, no Python with Pillow, a resize that cannot reach
the cap, and any unexpected error.

## Deliberately unchanged

`src/paths.ts:19` still points at `~/.config/pi-hashline-edit-pro`. Renaming the
state directory would orphan the live `hash-store.sqlite` (592 KB on this box)
and silently drop persisted undo history, so the path is kept.
