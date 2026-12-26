import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { InMemoryPostRepo } from "#src/features/post/index";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { createAgentPauseGate } from "#src/server/runtime/composition/agent-pause-gate";

/**
 * @file The assistant's off switch at a post's own address: a post the assistant scheduled for after
 * the switch went off is not served by the page route or the public post API, while a person's post
 * scheduled for the same moment is.
 */

test("a held assistant-scheduled post has no public address; a person's does", async (t) => {
  const deps = createRouteDeps();
  const { workspaceId } = deps;
  const rows = (["agent", "person"] as const).map((kind) => buildPostRecord({
    id: `held-${kind}`, slug: `held-${kind}`, workspaceId, title: `Held ${kind}`, status: "published", kind: "post",
    publishAt: "2021-01-01T00:00:00.000Z", updatedAt: "2019-01-01T00:00:00.000Z", createdByKind: kind,
  }));
  let heldSince: string | null = null;
  const agentPauseGate = createAgentPauseGate({
    store: {
      heldSince: async () => heldSince,
      hold: async ({ sinceIso }) => { heldSince ??= sinceIso; },
      release: async () => { heldSince = null; },
    },
    workspaceId, assistantEnabled: () => false, clock: { nowIso: () => "2020-01-01T00:00:00.000Z" },
  });
  await agentPauseGate.recordSwitchState();
  const server = createServer(createApp({ ...deps, agentPauseGate, postRepo: new InMemoryPostRepo({}, { initialRows: rows }) }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const api = (slug: string) => fetch(`${base}/api/content/v1/workspaces/${workspaceId}/posts/${slug}`);
  assert.equal((await api("held-person")).status, 200);
  assert.equal((await api("held-agent")).status, 404);
  assert.equal((await fetch(`${base}/held-person`)).status, 200);
  assert.equal((await fetch(`${base}/held-agent`)).status, 404);
});
