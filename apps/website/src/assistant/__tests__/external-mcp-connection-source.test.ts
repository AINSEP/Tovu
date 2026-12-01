import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import {
  buildExternalMcpFederationDeps,
  createStoredExternalMcpConnectionSource,
} from "../external-mcp-connection-source.js";
import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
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

async function allow() {
  return { allowed: true as const, reason: "matched" };
}

test("a repo whose listByWorkspaceId throws makes resolve() return [] and failures() return []", async (t) => {
  const warnLines: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnLines.push(args.join(" "));
  });

  const repo = new InMemoryExternalMcpServerRepo();
  t.mock.method(repo, "listByWorkspaceId", async () => { throw new Error("database is locked"); });
  const sealer = new AesGcmSecretSealer({ keyring: new InMemoryKeyring() });
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({
    repo,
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
  const repo = new InMemoryExternalMcpServerRepo();
  t.mock.method(repo, "listByWorkspaceId", async () => {
    if (listThrows) throw new Error("database is locked");
    return [badRow];
  });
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
  assert.ok(deps.onAuthFailed);
  const authError = new Error("401");
  await assert.rejects(() => deps.onAuthFailed!({ connectionId: "server-1", error: authError as never }), authError);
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

test("a non-Error roster failure is logged and a later resolve retries the same workspace", async t => {
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  const repo = new InMemoryExternalMcpServerRepo();
  const reads: string[] = [];
  let unavailable = true;
  const badRow = { workspaceId: WORKSPACE, serverId: "bad-row", enabled: true, transport: "carrier-pigeon" } as ExternalMcpServerRecord;
  t.mock.method(repo, "listByWorkspaceId", async (workspaceId: string) => {
    reads.push(workspaceId);
    if (unavailable) throw "roster temporarily unavailable";
    return [badRow];
  });
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({
    repo, workspaceId: WORKSPACE, log: "[roster-retry]",
    sealer: new AesGcmSecretSealer({ keyring: new InMemoryKeyring() }),
  }));

  assert.deepEqual(await source.resolve(), []);
  assert.deepEqual(source.failures(), []);
  assert.deepEqual(warnings, [["[roster-retry] mcp-federation: the stored external-MCP roster could not be read, continuing without it — roster temporarily unavailable"]]);

  unavailable = false;
  assert.deepEqual(await source.resolve(), []);
  assert.deepEqual(source.failures(), [{ connectionId: "bad-row", reason: "unsupported transport 'carrier-pigeon'" }]);
  assert.deepEqual(reads, [WORKSPACE, WORKSPACE]);
  assert.equal(warnings.length, 2, "the retry must read the available repo and diagnose its bad row");
});
