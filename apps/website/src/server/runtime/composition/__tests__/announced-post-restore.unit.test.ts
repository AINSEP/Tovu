import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import type { TrashAdapter } from "@jini-ai/cms/trash";
import { InMemoryPostRepo } from "#src/features/post/index";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { announcePostRestores } from "../announced-post-restore.js";
import { memoryPostTrashAdapter } from "../memory-deps/slices/trash-adapters-content.js";

const AT = "2026-06-01T00:00:00.000Z";
const input = { workspaceId: "workspace-1", entityId: "post-1", at: AT, expectedVersion: null };

function rig(fields: Partial<PostRecord>) {
  const postRepo = new InMemoryPostRepo({}, { initialRows: [buildPostRecord({ deletedAt: "2026-05-01T00:00:00.000Z", ...fields })] });
  const enqueued: { name: string; aggregateId: string | undefined; payload: unknown }[] = [];
  const outbox = new InMemoryOutbox();
  const enqueue = outbox.enqueue.bind(outbox);
  outbox.enqueue = async event => { enqueued.push({ name: event.name, aggregateId: event.aggregateId, payload: event.payload }); return enqueue(event); };
  const adapter = (inner: TrashAdapter = memoryPostTrashAdapter({ postRepo })) => announcePostRestores({ adapter: inner, postRepo: () => postRepo, outbox });
  return { adapter, enqueued, outbox, postRepo };
}

test("restoring a published post announces entry.published with who restored it", async () => {
  const { adapter, enqueued } = rig({});
  assert.equal((await adapter().unhide(input, { priorMarker: null, actor: { principalId: "owner-1" } })).ok, true);
  assert.deepEqual(enqueued, [{ name: "entry.published", aggregateId: "post-1", payload: { entryId: "post-1", contentType: "post", actorId: "owner-1" } }]);
});

test("a post that is not public after the restore announces nothing", async () => {
  for (const fields of [{ status: "draft" as const }, { publishAt: "2026-07-01T00:00:00.000Z" }]) {
    const { adapter, enqueued } = rig(fields);
    assert.equal((await adapter().unhide(input)).ok, true);
    assert.deepEqual(enqueued, []);
  }
});

test("a post that was already live, or a restore that was refused, announces nothing", async () => {
  const live = rig({ deletedAt: null });
  await live.adapter().unhide(input);
  assert.deepEqual(live.enqueued, []);

  const refused = rig({});
  const inner = memoryPostTrashAdapter({ postRepo: refused.postRepo });
  const result = await refused.adapter({ ...inner, unhide: async () => ({ ok: false, reason: "version-changed" }) }).unhide(input);
  assert.deepEqual(result, { ok: false, reason: "version-changed" });
  assert.deepEqual(refused.enqueued, []);
});

test("a failed enqueue fails the restore, so its transaction rolls back", async () => {
  const { adapter, outbox } = rig({});
  outbox.enqueue = async () => { throw new Error("outbox down"); };
  await assert.rejects(adapter().unhide(input), { message: "outbox down" });
});
