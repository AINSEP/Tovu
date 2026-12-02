import assert from "node:assert/strict";
import test from "node:test";

import { guardUserText } from "@jini-ai/chat/core";
import { CREDENTIAL_PASTE_MODEL_NOTE } from "#src/assistant/credential-guidance";
import { toWireSurfacePayload } from "../assistant-byok-turn.js";
import { resolveMessages } from "../assistant-byok-history.js";

/** BYOK request shaping: client history is validated fail-soft and bounded; surface emissions are
 * re-keyed to the wire shape, with only `mcp-ui` carrying the tool-use id. */

test("history keeps only well-formed user/assistant turns with non-empty text, guarding user text", () => {
  const user = "please draft the post";
  assert.deepEqual(resolveMessages({ raw: [
    null, "text", { role: "system", content: "x" }, { role: "user", content: 7 }, { role: "assistant", content: "" },
    { role: "user", content: user }, { role: "assistant", content: "Done." },
  ] }), [
    { role: "user", content: guardUserText({ text: user }, { modelNote: CREDENTIAL_PASTE_MODEL_NOTE, secretRedacted: false }) },
    { role: "assistant", content: "Done." },
  ]);
});

test("only the latest user turn carries the credential notice; an earlier flagged turn is guarded without it", () => {
  const earlier = "my key was pasted here before";
  const latest = "now publish the post";
  const resolved = resolveMessages({ raw: [
    { role: "user", content: earlier, secretRedacted: true }, { role: "assistant", content: "Noted." }, { role: "user", content: latest },
  ] });
  assert.deepEqual(resolved, [
    { role: "user", content: guardUserText({ text: earlier }, { modelNote: "", secretRedacted: true }) },
    { role: "assistant", content: "Noted." },
    { role: "user", content: guardUserText({ text: latest }, { modelNote: CREDENTIAL_PASTE_MODEL_NOTE, secretRedacted: false }) },
  ]);
  assert.notDeepEqual(resolved[0], { role: "user", content: guardUserText({ text: earlier }, { modelNote: CREDENTIAL_PASTE_MODEL_NOTE, secretRedacted: true }) },
    "the historical flag must not turn this request into another rotation warning");
});

test("a non-array history is empty and a long one keeps only the newest 40 turns", () => {
  assert.deepEqual(resolveMessages({ raw: { role: "user", content: "x" } }), []);
  const many = Array.from({ length: 45 }, (_, index) => ({ role: "assistant", content: `turn ${index}` }));
  const kept = resolveMessages({ raw: many });
  assert.equal(kept.length, 40);
  assert.deepEqual([kept[0]?.content, kept.at(-1)?.content], ["turn 5", "turn 44"]);
});

test("malformed trailing user entries cannot steal the current turn's credential notice", () => {
  const raw = [
    { role: "assistant", content: "Previous answer" },
    { role: "user", content: "Publish the draft", secretRedacted: true },
    { role: "user", content: "" },
    { role: "user", content: null },
    { role: "user" },
  ];
  const before = structuredClone(raw);
  const result = resolveMessages({ raw });
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], { role: "assistant", content: "Previous answer" });
  assert.equal(result[1]?.role, "user");
  assert.match(result[1]!.content, /Publish the draft/);
  assert.equal(result[1]!.content.includes(CREDENTIAL_PASTE_MODEL_NOTE), true);
  assert.deepEqual(raw, before, "sanitizing wire history must not rewrite the caller's entries");
});

test("a surface emission's own type/toolUseId never leak; only mcp-ui carries the route's tool-use id", () => {
  const payload = { type: "spoofed", toolUseId: "spoofed-id", html: "<b>ok</b>" };
  assert.deepEqual(toWireSurfacePayload({ emission: { channel: "mcp-ui", payload } as never, toolUseId: "tool-1" }), { html: "<b>ok</b>", type: "mcp-ui", toolUseId: "tool-1" });
  assert.deepEqual(toWireSurfacePayload({ emission: { channel: "a2ui", payload } as never, toolUseId: "tool-1" }), { html: "<b>ok</b>", type: "a2ui" });
  assert.deepEqual(payload, { type: "spoofed", toolUseId: "spoofed-id", html: "<b>ok</b>" }, "the emission itself is not mutated");
});
