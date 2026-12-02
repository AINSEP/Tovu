import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import {
  buildExternalMcpFederationDeps,
  createStoredExternalMcpConnectionSource,
} from "../external-mcp-connection-source.js";
import type { ExternalMcpServerRecord, ExternalMcpServerRepoPort } from "@jini-ai/core/contracts/hosted-mcp";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { saveExternalMcpServer } from "../../features/external-mcp/external-mcp-store.js";
import { DESKTOP_MCP_ID } from "../desktop-mcp-runtime.js";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";

/**
 * @file RED-first coverage for `external-mcp-connection-source.ts`'s two new pieces (design-byok
 * S2): `createStoredExternalMcpConnectionSource`'s whole-read-failure fallback, and
 * `buildExternalMcpFederationDeps`'s `onAuthFailed` being genuinely absent (not a no-op) when no
 * `oauth` is supplied.
 */

const WORKSPACE = "workspace-1";

function repoWhoseListThrows(error: Error): ExternalMcpServerRepoPort {
  const inner = new InMemoryExternalMcpServerRepo();
  return {
    listByWorkspaceId: () => Promise.reject(error),
    findByServerId: (input) => inner.findByServerId(input),
    upsert: (record) => inner.upsert(record), insert: (input) => inner.insert(input), updateIfVersion: (input) => inner.updateIfVersion(input), updateOAuthRuntime: (input) => inner.updateOAuthRuntime(input),
    deleteByServerId: (input) => inner.deleteByServerId(input),
    updateAccessIfCurrent: (input) => inner.updateAccessIfCurrent(input),
    tryClaimOAuthRefreshLease: (input) => inner.tryClaimOAuthRefreshLease(input),
    releaseOAuthRefreshLease: (input) => inner.releaseOAuthRefreshLease(input),
  };
}

async function allow() {
  return { allowed: true as const, reason: "matched" };
}

test("a repo whose listByWorkspaceId throws makes resolve() return [] and failures() return []", async (t) => {
  const warnLines: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnLines.push(args.join(" "));
  });

  const sealer = new AesGcmSecretSealer({ keyring: new InMemoryKeyring() });
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({
    repo: repoWhoseListThrows(new Error("database is locked")),
    sealer,
    workspaceId: WORKSPACE,
    log: "[assistant-byok]",
  }));

  const resolved = await source.resolve();

  assert.deepEqual(resolved, []);
  assert.deepEqual(source.failures(), []);
  assert.ok(
    warnLines.some((line) =>
      line.startsWith(
        "[assistant-byok] mcp-federation: the stored external-MCP roster could not be read, continuing without it — ",
      ),
    ),
    `expected a warn line with the roster-unreadable prefix; got: ${JSON.stringify(warnLines)}`,
  );
});

test("failures() is replaced on every resolve(), never appended, and a whole-read failure clears it", async (t) => {
  const warnLines: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnLines.push(args.join(" "));
  });

  let listThrows = false;
  const badRow = { workspaceId: WORKSPACE, serverId: "bad-row", enabled: true, transport: "carrier-pigeon" } as ExternalMcpServerRecord;
  const repo: ExternalMcpServerRepoPort = {
    ...repoWhoseListThrows(new Error("database is locked")),
    listByWorkspaceId: () => (listThrows ? Promise.reject(new Error("database is locked")) : Promise.resolve([badRow])),
  };
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({
    repo,
    sealer: new AesGcmSecretSealer({ keyring: new InMemoryKeyring() }),
    workspaceId: WORKSPACE,
    log: "[assistant-byok]",
  }));

  assert.deepEqual(await source.resolve(), []);
  assert.deepEqual(await source.resolve(), [], "a second read of the same bad row must replace, not append to, the first");
  assert.deepEqual(source.failures(), [{ connectionId: "bad-row", reason: "unsupported transport 'carrier-pigeon'" }]);
  assert.ok(
    warnLines.includes("[assistant-byok] mcp-federation: stored server 'bad-row' skipped — unsupported transport 'carrier-pigeon'"),
    `expected the per-row skip warning; got: ${JSON.stringify(warnLines)}`,
  );

  listThrows = true;
  assert.deepEqual(await source.resolve(), []);
  assert.deepEqual(source.failures(), [], "a total read outage must not leave the earlier per-row failure behind");
});

test("buildExternalMcpFederationDeps omits onAuthFailed entirely when oauth is absent", () => {
  const deps = buildExternalMcpFederationDeps(testSiteLayoutContext({
    authorize: allow,
    workspaceId: WORKSPACE,
    repo: new InMemoryExternalMcpServerRepo(),
  }));

  assert.equal(deps.onAuthFailed, undefined);
  assert.equal(deps.authorize, allow);
  assert.equal(deps.workspaceId, WORKSPACE);
  assert.equal(typeof deps.assertConnectionUsable, "function");
});

test("buildExternalMcpFederationDeps wires onAuthFailed to oauth.reportAuthFailure when oauth is present", async () => {
  const calls: { connectionId: string; error: Error }[] = [];
  const oauth = {
    async reportAuthFailure(serverId: string, error: Error): Promise<never> {
      calls.push({ connectionId: serverId, error });
      throw error;
    },
  };

  const deps = buildExternalMcpFederationDeps(testSiteLayoutContext({
    authorize: allow,
    workspaceId: WORKSPACE,
    repo: new InMemoryExternalMcpServerRepo(),
    oauth,
  }));

  assert.equal(typeof deps.onAuthFailed, "function");
  const authError = new Error("401");
  await assert.rejects(() => deps.onAuthFailed?.({ connectionId: "server-1", error: authError as never }) ?? Promise.resolve(), authError);
  assert.deepEqual(calls, [{ connectionId: "server-1", error: authError }]);
});

test("buildExternalMcpFederationDeps leaves confirmCall unset without a surface exchange store, so writes fail closed", () => {
  const deps = buildExternalMcpFederationDeps(testSiteLayoutContext({ authorize: allow, workspaceId: WORKSPACE, repo: new InMemoryExternalMcpServerRepo() }));
  assert.equal("confirmCall" in deps, false);
});

test("buildExternalMcpFederationDeps wires a per-call confirmer when a surface exchange store is supplied", () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deps = buildExternalMcpFederationDeps(testSiteLayoutContext({ authorize: allow, workspaceId: WORKSPACE, repo: new InMemoryExternalMcpServerRepo(), surfaceExchanges }));
  assert.equal(typeof deps.confirmCall, "function");
});

test("legacy desktop cleanup keeps suppression and emits redacted cause", async t => {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args.join(" ")));
  const repo = new InMemoryExternalMcpServerRepo();
  t.mock.method(repo, "findByServerId", async () => { throw new Error("legacy lookup context password=MCP_CLEANUP_CANARY"); });
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ repo, sealer: new AesGcmSecretSealer({ keyring: new InMemoryKeyring() }), workspaceId: WORKSPACE, log: "[cleanup-test]", desktopOwned: true }));
  assert.deepEqual(await source.resolve(), []);
  assert.match(warnings.join(" "), /legacy desktop MCP cleanup.*legacy lookup context/);
  assert.doesNotMatch(warnings.join(" "), /MCP_CLEANUP_CANARY/);
});

for (const scenario of [
  { name: "owned stdio", desktopOwned: true, transport: "stdio", deleted: true, admitted: false },
  { name: "unowned stdio", desktopOwned: false, transport: "stdio", deleted: false, admitted: false },
  { name: "owned HTTP", desktopOwned: true, transport: "streamable_http", deleted: false, admitted: true },
  { name: "missing desktop row", desktopOwned: true, transport: null, deleted: false, admitted: false },
] as const) {
  test(`legacy desktop cleanup respects exact identity and transport: ${scenario.name}`, async t => {
    const repo = new InMemoryExternalMcpServerRepo();
    const keyring = new InMemoryKeyring();
    const sealer = new AesGcmSecretSealer({ keyring });
    const clock = { nowMs: () => 1_790_000_000_000, nowIso: () => "2026-09-22T14:13:20.000Z" };
    const deps = { repo, keyring, sealer, clock };
    const common = { workspaceId: WORKSPACE, label: "Tovu Desktop", authMode: "none" as const, enabled: true,
      url: "https://example.test/mcp", command: "node", args: "", allowedToolNames: "ping", writeAllowedToolNames: "", principalId: "owner" };
    await saveExternalMcpServer(deps, { ...common, serverId: "unrelated", transport: "stdio" });
    if (scenario.transport !== null) {
      await saveExternalMcpServer(deps, { ...common, serverId: DESKTOP_MCP_ID, transport: scenario.transport });
    }
    const key = { workspaceId: WORKSPACE, serverId: DESKTOP_MCP_ID };
    const before = await repo.findByServerId(key);
    const unrelated = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "unrelated" });
    const lookup = t.mock.method(repo, "findByServerId");
    const deletion = t.mock.method(repo, "deleteByServerId");
    const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ repo, sealer,
      workspaceId: WORKSPACE, log: "[legacy-test]", desktopOwned: scenario.desktopOwned, isPluginEnabled: async () => true }));

    assert.deepEqual((await source.resolve()).map(c => c.config.connectionId).sort(),
      scenario.admitted ? [DESKTOP_MCP_ID, "unrelated"].sort() : ["unrelated"]);
    assert.deepEqual(source.failures(), []);
    assert.deepEqual(lookup.mock.calls.map(call => call.arguments), scenario.desktopOwned ? [[key]] : []);
    assert.deepEqual(deletion.mock.calls.map(call => call.arguments), scenario.deleted ? [[key]] : []);
    assert.deepEqual(await repo.findByServerId(key), scenario.deleted ? null : before);
    assert.deepEqual(await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "unrelated" }), unrelated);
  });
}

test("a failed legacy desktop deletion still suppresses stdio admission and leaves other servers usable", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const clock = { nowMs: () => 1_790_000_000_000, nowIso: () => "2026-09-22T14:13:20.000Z" };
  for (const serverId of [DESKTOP_MCP_ID, "usable"]) {
    await saveExternalMcpServer({ repo, keyring, sealer, clock }, { workspaceId: WORKSPACE, serverId,
      transport: "stdio", authMode: "none", enabled: true, command: "node", url: "", args: "",
      allowedToolNames: "ping", writeAllowedToolNames: "", principalId: "owner" });
  }
  const deletion = t.mock.method(repo, "deleteByServerId", async () => { throw new Error("database locked"); });
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ repo, sealer, workspaceId: WORKSPACE,
    desktopOwned: true, log: "[delete-test]", isPluginEnabled: async () => true }));

  assert.deepEqual((await source.resolve()).map(c => c.config.connectionId), ["usable"]);
  assert.deepEqual(source.failures(), []);
  assert.deepEqual(deletion.mock.calls.map(call => call.arguments), [[{ workspaceId: WORKSPACE, serverId: DESKTOP_MCP_ID }]]);
  assert.equal((await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DESKTOP_MCP_ID }))?.transport, "stdio");
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /legacy desktop MCP cleanup unavailable; stdio admission suppressed.*database locked/);
});
