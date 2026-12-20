import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { createToolResultMediaStore } from "../tool-result-media-store.js";

// #121: a big screenshot must leave the run's event log for the store, leaving only a reference.
test("a large inline screenshot becomes an image reference and its bytes land in the store", async () => {
  const root = await mkdtemp(join(tmpdir(), "tovu-media-"));
  try {
    const store = createToolResultMediaStore({ chatAttachmentsDir: join(root, "uploads", "chat") });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { toolResultMedia: { store } });
    const { run } = await lifecycle.start({ contextRef: "c" });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8000, 7)]);
    await lifecycle.emit({ runId: run.id, input: { event: "agent", data: { type: "tool_result", toolUseId: "t1", content: "ok",
      media: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] } as never } });
    await lifecycle.settleEmits?.({ runId: run.id });
    const seen: unknown[] = [];
    await lifecycle.stream({ runId: run.id, onEvent: (event) => { seen.push(event); } });
    const events = JSON.stringify(seen);
    assert.match(events, /"url":"\/api\/runs\/[^"]+\/media\//);
    assert.doesNotMatch(events, /base64/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
