import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { createPublishContentPeer, deletePublishContentPeer, listPublishContentPeers, resolvePeerCredential, updatePublishContentPeer, getPublishContentPeerSummary, selectConnectedDestination, saveConnectedDestination, removeConnectedDestination } from "@jini-ai/cms/publish/content/peer-registry";
import { PublishContentPeerDuplicateLabelError } from "@jini-ai/cms/publish/content/peers";
import { contentKernel } from "#src/platform/db/content-kernel";
import { ensureVaultRepoFixture } from "#src/platform/db/repos/__tests__/vault-repo.fixture";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { SqlitePublishContentPeerRepo } from "#src/features/publish-content/publish-content-peer-repo.sqlite";
import { workspaces } from "#src/platform/db/schema.sqlite";

/**
 * @file Task 10 of the publish-content (Publish Content) feature —
 * `ADS-memory/reports/2026-09-18-publish-feature-implementation-plan.md` §4 task 10.
 *
 * The real SQLite adapter against a fresh file-backed content.db built from the real Drizzle
 * migrations. Not a copy of a site's `content.db`: that file is untracked (absent in a clean clone)
 * and holds whatever peers its owner has added, which broke exact-list assertions here.
 *
 * What only a real database can prove, and what the in-memory adapter therefore cannot:
 * - the `(workspace_id, label)` UNIQUE index really rejects a duplicate, and the driver error that
 *   produces is really the one `peers.ts`'s `isUniqueLabelViolation` recognises;
 * - the four nullable `sealed_*` columns round-trip as ONE opaque group, including the "no
 *   credential yet" shape;
 * - the ciphertext really is at rest in the file, so the sealing is not an in-memory illusion.
 */

const WORKSPACE_ID = "workspace-local";
const API_KEY = "tovu_live_0123456789abcdef";

/** Builds a fresh file-backed content.db in a throwaway temp dir from the real migrations, holding
 *  only the workspace row the peers' FK needs. A file (not `:memory:`) so a second connection can
 *  prove the bytes landed on disk. */
async function createFreshContentDbInTempDir(): Promise<{ readonly dir: string; readonly dbPath: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "publish-content-peer-repo-test-"));
  const dbPath = path.join(dir, "content.db");
  const db = openContentDb({ filePath: dbPath });
  db.insert(workspaces)
    .values({ id: WORKSPACE_ID, name: WORKSPACE_ID, slug: WORKSPACE_ID, createdAt: "2026-09-18T00:00:00.000Z" })
    .run();
  await ensureVaultRepoFixture({ kernel: contentKernel({ store: db }) });
  db.$client.close();
  return { dir, dbPath };
}

function makeDeps(dbPath: string, idPrefix: string) {
  let n = 0;
  const keyring = new InMemoryKeyring();
  return {
    repo: new SqlitePublishContentPeerRepo(contentKernel({ store: openContentDb({ filePath: dbPath }) })),
    sealer: new AesGcmSecretSealer({ keyring }),
    keyring,
    clock: { nowMs: () => Date.parse("2026-09-18T00:00:00.000Z") },
    idGen: { newId: () => `${idPrefix}-${++n}` },
  };
}

test("a peer round-trips through the real secrets_vault table, sealed at rest", async () => {
  const { dir, dbPath } = await createFreshContentDbInTempDir();
  try {
    const deps = makeDeps(dbPath, "peer");
    const created = await createPublishContentPeer({
                                                     deps,
                                                     input: {
        workspaceId: WORKSPACE_ID,
        label: "production",
        baseUrl: "https://tovu.example.com/",
        remoteWorkspaceId: "remote-ws-9",
        apiKey: API_KEY,
      }
                                                   });
    assert.deepEqual(created, {
      id: "peer-1",
      label: "production",
      baseUrl: "https://tovu.example.com",
      remoteWorkspaceId: "remote-ws-9",
      masked: "••••cdef",
      hasCredential: true,
    });

    // Re-open the file through a SECOND connection: this is what proves the bytes actually landed,
    // rather than living in the first connection's memory.
    const reread = makeDeps(dbPath, "unused");
    const listed = await listPublishContentPeers({ deps: { repo: reread.repo }, input: { workspaceId: WORKSPACE_ID } });
    assert.deepEqual(listed, [created]);

    const stored = await reread.repo.findById({ workspaceId: WORKSPACE_ID, id: "peer-1" });
    assert.ok(stored?.sealed, "the sealed group must survive the round trip whole");
    assert.equal(stored.sealed.ciphertext.includes(API_KEY), false, "the key must be at rest as ciphertext, not plaintext");

    const resolved = await resolvePeerCredential({ deps: { repo: deps.repo, sealer: deps.sealer }, input: { workspaceId: WORKSPACE_ID, id: "peer-1" } });
    assert.equal(resolved.apiKey, API_KEY);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the real (workspace_id, label) UNIQUE index produces the driver error the store translates", async () => {
  const { dir, dbPath } = await createFreshContentDbInTempDir();
  try {
    const deps = makeDeps(dbPath, "peer");
    const input = {
      workspaceId: WORKSPACE_ID,
      label: "production",
      baseUrl: "https://tovu.example.com",
      remoteWorkspaceId: "remote-ws-9",
      apiKey: API_KEY,
    };
    await createPublishContentPeer({ deps, input });
    await assert.rejects(
      () => createPublishContentPeer({ deps, input: { ...input, baseUrl: "https://other.example.com" } }),
      (err: unknown) => err instanceof PublishContentPeerDuplicateLabelError
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a row whose sealed group is absent reads back as hasCredential:false, not as a torn record", async () => {
  const { dir, dbPath } = await createFreshContentDbInTempDir();
  try {
    const deps = makeDeps(dbPath, "peer");
    await createPublishContentPeer({
                                     deps,
                                     input: {
        workspaceId: WORKSPACE_ID,
        label: "production",
        baseUrl: "https://tovu.example.com",
        remoteWorkspaceId: "remote-ws-9",
        apiKey: API_KEY,
      }
                                   });
    const stored = await deps.repo.findById({ workspaceId: WORKSPACE_ID, id: "peer-1" });
    assert.ok(stored);
    await deps.repo.update({ record: { ...stored, sealed: null, masked: null } });

    const [summary] = await listPublishContentPeers({ deps: { repo: deps.repo }, input: { workspaceId: WORKSPACE_ID } });
    assert.equal(summary.hasCredential, false);
    assert.equal(summary.masked, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("update and delete hit the real table by (workspace_id, id)", async () => {
  const { dir, dbPath } = await createFreshContentDbInTempDir();
  try {
    const deps = makeDeps(dbPath, "peer");
    await createPublishContentPeer({
                                     deps,
                                     input: {
        workspaceId: WORKSPACE_ID,
        label: "production",
        baseUrl: "https://tovu.example.com",
        remoteWorkspaceId: "remote-ws-9",
        apiKey: API_KEY,
      }
                                   });

    const renamed = await updatePublishContentPeer({ deps, input: { workspaceId: WORKSPACE_ID, id: "peer-1", label: "prod-eu" } });
    assert.equal(renamed.label, "prod-eu");
    assert.equal((await listPublishContentPeers({ deps: { repo: deps.repo }, input: { workspaceId: WORKSPACE_ID } }))[0].label, "prod-eu");

    await deletePublishContentPeer({ deps: { repo: deps.repo }, input: { workspaceId: WORKSPACE_ID, id: "peer-1" } });
    assert.deepEqual(await listPublishContentPeers({ deps: { repo: deps.repo }, input: { workspaceId: WORKSPACE_ID } }), []);
    // Idempotent: deleting again is a success, matching the DELETE route contract.
    await deletePublishContentPeer({ deps: { repo: deps.repo }, input: { workspaceId: WORKSPACE_ID, id: "peer-1" } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("credential rotation and moving or removing a connected destination preserve the unrelated outgoing peer", async () => {
  const { dir, dbPath } = await createFreshContentDbInTempDir();
  const db = openContentDb({ filePath: dbPath });
  let nextId = 0;
  const keyring = new InMemoryKeyring();
  const deps = {
    repo: new SqlitePublishContentPeerRepo(contentKernel({ store: db })),
    sealer: new AesGcmSecretSealer({ keyring }),
    keyring,
    clock: { nowMs: () => Date.parse("2026-09-18T00:00:00.000Z") },
    idGen: { newId: () => `peer-${++nextId}` },
  };
  try {
    await createPublishContentPeer({
                                     deps,
                                     input: { workspaceId: WORKSPACE_ID, label: "manual", baseUrl: "https://manual.example.com",
        remoteWorkspaceId: "remote-manual", apiKey: API_KEY }
                                   });
    assert.equal((await resolvePeerCredential({ deps, input: { workspaceId: WORKSPACE_ID, id: "peer-1" } })).apiKey, API_KEY);
    await updatePublishContentPeer({ deps, input: { workspaceId: WORKSPACE_ID, id: "peer-1", apiKey: "replacement-key-9999" } });
    assert.equal((await resolvePeerCredential({ deps, input: { workspaceId: WORKSPACE_ID, id: "peer-1" } })).apiKey, "replacement-key-9999");
    assert.deepEqual(await getPublishContentPeerSummary({ deps, input: { workspaceId: WORKSPACE_ID, id: "peer-1" } }), {
      id: "peer-1", label: "manual", baseUrl: "https://manual.example.com", remoteWorkspaceId: "remote-manual", masked: "••••9999", hasCredential: true,
    });
    const manual = await deps.repo.findById({ workspaceId: WORKSPACE_ID, id: "peer-1" });
    assert.ok(manual?.sealed);
    await saveConnectedDestination({ deps, input: { workspaceId: WORKSPACE_ID, label: "first", baseUrl: "https://first.example.com", remoteWorkspaceId: "remote-first" } });
    const reconnected = await saveConnectedDestination({ deps, input: { workspaceId: WORKSPACE_ID, label: "first rebuilt", baseUrl: "https://first.example.com", remoteWorkspaceId: "remote-first-new" } });
    assert.equal(reconnected.id, "peer-2");
    assert.equal(reconnected.remoteWorkspaceId, "remote-first-new");
    await saveConnectedDestination({ deps, input: { workspaceId: WORKSPACE_ID, label: "second", baseUrl: "https://second.example.com", remoteWorkspaceId: "remote-second" } });
    const rows = await deps.repo.listByWorkspace({ workspaceId: WORKSPACE_ID });
    assert.deepEqual(rows.map(row => row.id).sort(), ["peer-1", "peer-3"]);
    assert.equal(selectConnectedDestination({ rows })?.baseUrl, "https://second.example.com");
    assert.deepEqual(await deps.repo.findById({ workspaceId: WORKSPACE_ID, id: "peer-1" }), manual);
    assert.equal(await removeConnectedDestination({ deps, input: { workspaceId: WORKSPACE_ID, baseUrl: "https://manual.example.com" } }), false);
    assert.equal(await removeConnectedDestination({ deps, input: { workspaceId: "foreign-workspace", baseUrl: "https://second.example.com" } }), false);
    assert.equal(await removeConnectedDestination({ deps, input: { workspaceId: WORKSPACE_ID, baseUrl: "https://second.example.com" } }), true);
    assert.equal(await removeConnectedDestination({ deps, input: { workspaceId: WORKSPACE_ID, baseUrl: "https://second.example.com" } }), false);
    assert.deepEqual(await deps.repo.listByWorkspace({ workspaceId: WORKSPACE_ID }), [manual]);
    assert.equal((await resolvePeerCredential({ deps, input: { workspaceId: WORKSPACE_ID, id: "peer-1" } })).apiKey, "replacement-key-9999");
  } finally {
    db.$client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
