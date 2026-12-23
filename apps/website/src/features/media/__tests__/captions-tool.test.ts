/** @file media_set_captions stores the track the public player renders, and refuses files it could not. */
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryVersionedMediaRepo, type MediaRecord } from "@jini-ai/cms/media";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { buildMediaCaptionsRegistrations } from "../captions-tool.js";

const WORKSPACE_ID = "00000000-0000-4000-8000-0000000000d1";
const SHA = { video: "a".repeat(64), vtt: "b".repeat(64), jpeg: "c".repeat(64) };

function record(id: string, sha256: string, overrides: Partial<MediaRecord> = {}): MediaRecord {
  return {
    id, slug: id, title: id, workspaceId: WORKSPACE_ID, source: { sha256 }, alt: "", caption: "", credit: "", status: "active",
    createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", version: 1,
    width: null, height: null, cssClass: null, htmlAttributes: null, captions: null, ...overrides,
  };
}

async function harness() {
  const mediaRepo = new InMemoryVersionedMediaRepo({}, { initialRows: [
    record("video", SHA.video), record("subs", SHA.vtt), record("still", SHA.jpeg), record("binned", SHA.vtt, { status: "trashed" }),
  ] });
  const mediaContentTypeStore = new InMemoryMediaContentTypeStore();
  for (const [sha256, contentType] of [[SHA.video, "video/mp4"], [SHA.vtt, "text/vtt"], [SHA.jpeg, "image/jpeg"]] as const) {
    await mediaContentTypeStore.set({ workspaceId: WORKSPACE_ID, sha256, contentType });
  }
  const [registration] = buildMediaCaptionsRegistrations({ authorize: async () => ({ allowed: true, reason: "" }), workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse("2026-12-22T00:00:00.000Z") }, mediaRepo, mediaContentTypeStore });
  assert.ok(registration);
  const call = async (input: Record<string, unknown>) => registration.handler({ executionId: "exec-1", principal: { id: "owner" }, run: { id: "run-1" }, signal: new AbortController().signal, input });
  const stored = async () => mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "video" });
  return { call, stored };
}

test("captions are set, relabelled and removed", async () => {
  const { call, stored } = await harness();
  await call({ mediaId: "video", captionsAssetId: "subs", srclang: "en", label: "English", expectedVersion: 1 });
  assert.deepEqual((await stored())?.captions, { assetId: "subs", srclang: "en", label: "English" });
  await call({ mediaId: "video", label: "English (US)" });
  assert.deepEqual((await stored())?.captions, { assetId: "subs", srclang: "en", label: "English (US)" });
  await call({ mediaId: "video", captionsAssetId: "" });
  assert.equal((await stored())?.captions, null);
  assert.equal((await stored())?.version, 4);
});

test("a file that is not .vtt, one in Trash, a bad language and a stale version each save nothing", async () => {
  const { call, stored } = await harness();
  await assert.rejects(call({ mediaId: "video", captionsAssetId: "still", srclang: "en" }), /not a \.vtt captions file/);
  await assert.rejects(call({ mediaId: "video", captionsAssetId: "binned", srclang: "en" }), /is in Trash/);
  await assert.rejects(call({ mediaId: "video", captionsAssetId: "subs", srclang: "English" }), /short code/);
  await assert.rejects(call({ mediaId: "video", captionsAssetId: "subs", srclang: "en", expectedVersion: 7 }), /now version 1/);
  assert.equal((await stored())?.version, 1);
});
