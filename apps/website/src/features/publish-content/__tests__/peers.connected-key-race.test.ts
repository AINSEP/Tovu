/**
 * @file A saved key that lands while a connection is being refreshed must survive.
 *
 * The connect flow lists the workspace's rows, decides which one is keyless, then writes. A key
 * saved on that row between the read and the write is not visible to the decision, so the write
 * would replace the sealed value with the keyless marker (or delete the row when the connection
 * moves). `connectedPeerRepo` rechecks at the storage boundary and refuses instead.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { VaultError, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { resolvePeerCredential, saveConnectedDestination, updatePublishContentPeer, type PublishContentPeerWriteDeps } from "@jini-ai/cms/publish/content/peer-registry";
import { InMemoryKeyring } from "../../webhooks/keyring.env.js";
import { connectedPeerRepo, InMemoryPublishContentPeerRepo, VaultPublishContentPeerRepo } from "../peers.js";

const WORKSPACE = "ws";
const SITE_A = "https://site-a.example";
const SITE_B = "https://site-b.example";
const SAVED_KEY = ["saved", "peer", "credential"].join("-");

function fixture() {
  const plain = new InMemoryPublishContentPeerRepo();
  const keyring = new InMemoryKeyring();
  let id = 0;
  const deps: PublishContentPeerWriteDeps = { repo: plain, keyring, sealer: new AesGcmSecretSealer({ keyring }), clock: { nowMs: () => 0 }, idGen: { newId: () => `peer-${++id}` } };
  const connection = (baseUrl: string) => ({ workspaceId: WORKSPACE, label: baseUrl, baseUrl, remoteWorkspaceId: "remote" });
  /** A repo whose list result goes stale: `afterList` runs once the rows have been read. */
  const racing = (afterList: () => Promise<void>) => {
    const vault: VaultRepoPort = {
      find: plain.vault.find.bind(plain.vault), put: plain.vault.put.bind(plain.vault), delete: plain.vault.delete.bind(plain.vault),
      patchMeta: plain.vault.patchMeta.bind(plain.vault),
      async list(query, options) { const rows = await plain.vault.list(query, options); await afterList(); return rows; },
    };
    return connectedPeerRepo({ repo: new VaultPublishContentPeerRepo({ vault }) });
  };
  return { plain, deps, connection, racing };
}

async function expectKeyIntact({ deps, id }: { deps: PublishContentPeerWriteDeps; id: string }): Promise<void> {
  const credential = await resolvePeerCredential({ deps, input: { workspaceId: WORKSPACE, id } });
  assert.equal(credential.apiKey, SAVED_KEY);
}

test("a key saved while a connection is refreshed is kept, and the refresh is refused", async () => {
  const { plain, deps, connection, racing } = fixture();
  const connected = await saveConnectedDestination({ deps: { ...deps, repo: plain }, input: connection(SITE_A) });
  const saveKey = () => updatePublishContentPeer({ deps, input: { workspaceId: WORKSPACE, id: connected.id, apiKey: SAVED_KEY } }).then(() => undefined);
  await assert.rejects(
    saveConnectedDestination({ deps: { ...deps, repo: racing(saveKey) }, input: connection(SITE_A) }),
    (err: unknown) => err instanceof VaultError && err.code === "conflict",
  );
  await expectKeyIntact({ deps, id: connected.id });
});

test("a key saved on the connection being replaced is kept when the connection moves to another address", async () => {
  const { plain, deps, connection, racing } = fixture();
  const connected = await saveConnectedDestination({ deps: { ...deps, repo: plain }, input: connection(SITE_A) });
  const saveKey = () => updatePublishContentPeer({ deps, input: { workspaceId: WORKSPACE, id: connected.id, apiKey: SAVED_KEY } }).then(() => undefined);
  await assert.rejects(
    saveConnectedDestination({ deps: { ...deps, repo: racing(saveKey) }, input: connection(SITE_B) }),
    (err: unknown) => err instanceof VaultError && err.code === "conflict",
  );
  await expectKeyIntact({ deps, id: connected.id });
  assert.equal((await plain.listByWorkspace({ workspaceId: WORKSPACE })).length, 1);
});
