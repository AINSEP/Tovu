import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext, deferredTestAgentPluginLayout } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import { resolveSiteRoot } from "../../../../platform/site-dir/index.js";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { SurfaceEmitter, ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import type { SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file C2 busy-mapping proof for `plugins_uninstall`'s Agent Plugin family (t91 R2, 2026-09-16): when the
 * cross-process activations.json write lock is busy, the tool must return
 * `{uninstalled:false, reason:"activations-busy", ...}` — the same ADR-055 Decision 6 RESULT shape
 * `plugins_set_enabled` returns for the sibling family, never an opaque thrown error. Mirrors this
 * directory's sibling `agent-plugin-uninstall-tool.integration.test.ts`'s UNREADABLE tests, but
 * formerly forced the failure by mocking `@jini-ai/platform/fs/file-lock` rather than corrupting the file, per this
 * repo's proven `activation-lock-busy.unit.test.ts` idiom: `mock.module()` is registered, spreading
 * the real module's own exports through it, before the host activation binding/`tool-registrations.js` are ever
 * imported, and each is imported only once, dynamically.
 *
 * RETARGETED (S4, 2026-09-24) from the deleted standalone `agent_plugins_uninstall` onto
 * `plugins_uninstall` with `family: "agent-plugin"`; only the registration, tool id and input changed.
 *
 * The package is confirmed STILL installed afterwards, and `uninstall.ts`'s `restoreStagedTrees`
 * leaves no staged/quarantined leftovers — a busy lock is a refused delete, not a partial one.
 * The historical module replacement above is now filesystem DI into that same uninstall owner.
 */

// The lock error classes live in core's runtime contract; platform keeps the filesystem lock itself.
const { FileLockTimeoutError } = await import("@jini-ai/core/contracts/runtime");

const realFsp = await import("node:fs/promises");
let behavior: typeof realFsp.open = realFsp.open;
const { createTovuAgentPluginLifecycle, installAgentPlugin } = await import("../../lifecycle.js");
// The real uninstall owner stages and restores disk trees; only lock acquisition is faulted.
const lifecycle = createTovuAgentPluginLifecycle({ layout: deferredTestAgentPluginLayout }, { bundledSourceRoot: bundledAgentPluginsDir(),
  filesystem: { ...realFsp, open: (...args) => behavior(...args) },
});
const { resolveAgentPluginLayout } = await import("#src/features/agent-plugins/layout");
const { setAgentPluginActivation } = (await import("../../activation-effects.js")).agentPluginActivations;
const { forceRemove } = await import("../fixtures/force-remove.js");
const { buildPluginsUninstallRegistration } = await import("../fixtures/plugins-uninstall-registration.js");
const { createSurfaceExchangeStore } = await import("@jini-ai/daemon/surface-exchanges");

type AgentPluginArchiveEntry = Parameters<typeof reader>[0][number];
type AgentPluginUninstallToolDeps = Parameters<typeof buildPluginsUninstallRegistration>[0];

const WORKSPACE_A = "88888888-8888-4888-8888-888888888888";
const TOOL_ID = "plugins_uninstall";
const PRINCIPAL_ID = "principal-1";

function reader(entries: readonly { kind: "file"; entryPath: string; declaredSize: number; executable: boolean; openReadStream(): AsyncGenerator<Uint8Array> }[]) {
  return {
    async *entries() {
      yield* entries;
    },
  };
}

function fileEntry(entryPath: string, content: string) {
  const bytes = Buffer.from(content, "utf8");
  return {
    kind: "file" as const,
    entryPath,
    declaredSize: bytes.byteLength,
    executable: false,
    async *openReadStream() {
      yield bytes;
    },
  };
}

async function withAgentPluginsDir<T>(fn: (agentPluginsDir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-agent-plugin-uninstall-busy-test-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    return await fn(dir);
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
}

async function installReal(workspaceId: string, pluginId: string, archiveSeed: string) {
  const manifest = JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0" });
  const archive = new Uint8Array(Buffer.from(archiveSeed));
  const digest = createHash("sha256").update(archive).digest("hex");
  const entries: AgentPluginArchiveEntry[] = [fileEntry("plugin.json", manifest), fileEntry(`skills/${pluginId}/SKILL.md`, `# ${pluginId}\n`)];
  return installAgentPlugin({ archive, expectedSha256: digest, archiveReader: reader(entries), layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }), workspaceId });
}

/** Every call picks the Agent Plugin branch of `plugins_uninstall`; `family` is required. */
function fakeCtx(input: Record<string, unknown>, options: { emitSurface?: SurfaceEmitter } = {}): ToolExecutionContext {
  return {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input: { family: "agent-plugin", ...input },
    signal: new AbortController().signal,
    ...(options.emitSurface ? { emitSurface: options.emitSurface } : {}),
  };
}

function fakeDeps(): { deps: AgentPluginUninstallToolDeps } {
  return {
    deps: testSiteLayoutContext({
      workspaceId: WORKSPACE_A,
      agentPluginLayout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
      preferences: { locale: async () => "en" },
      authorize: async () => ({ allowed: true, reason: "matched" }),
      uninstallAgentPlugin: lifecycle.uninstallAgentPlugin,
    }),
  };
}

function findRegistration(deps: AgentPluginUninstallToolDeps, surfaceExchanges: SurfaceExchangeStore = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })): ToolRegistration {
  return buildPluginsUninstallRegistration(deps, { surfaceExchanges });
}

function surfaceRecorder() {
  const emitted: unknown[] = [];
  // Promise executors run synchronously, before emitSurface can be returned to a caller.
  let resolveFirst!: (surface: unknown) => void;
  const first = new Promise<unknown>((resolve) => {
    resolveFirst = resolve;
  });
  const emitSurface: SurfaceEmitter = async (surface) => {
    emitted.push(surface);
    resolveFirst(surface);
  };
  return { emitted, first, emitSurface };
}

function surfaceHtml(surface: unknown): string {
  return (surface as { payload: { resource: { resource: { text: string } } } }).payload.resource.resource.text;
}

const SURFACE_EXCHANGE_ID_PARAM = "exchangeId";

function exchangeIdFromSurface(surface: unknown): string {
  const match = surfaceHtml(surface).match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

async function waitForDialog(first: Promise<unknown>, pending: Promise<unknown>): Promise<unknown> {
  const settled = pending.then(
    (result) => ({ dialog: false as const, outcome: JSON.stringify(result) }),
    (error: unknown) => ({ dialog: false as const, outcome: String(error) }),
  );
  const winner = await Promise.race([first.then((surface) => ({ dialog: true as const, surface })), settled]);
  if (!winner.dialog) assert.fail(`the call settled without raising a confirmation dialog: ${winner.outcome}`);
  return winner.surface;
}

/** Times out ONLY the lock whose path ends with `lockBasename`; every other lock is the real one.
 *  Layout B (2026-10-04) put a per-plugin state lock (`staging/.plugin-state-<id>.lock`) in front of
 *  the activations one, so "every lock is busy" no longer reaches the activations lock at all — each
 *  test names the one lock it means. */
function timeoutBehavior(pid: number, lockBasename = "activations.json.lock"): typeof behavior {
  return async (...args) => {
    const lockPath = String(args[0]);
    if (path.basename(lockPath) !== lockBasename) return realFsp.open(...args);
    const holder = { pid, hostname: "otherhost", token: "t", acquiredAt: new Date().toISOString() };
    throw new FileLockTimeoutError({ lockPath, holder, waitedMs: 15_000 });
  };
}

function busyOutput(pluginId: string) {
  return {
    uninstalled: false,
    cancelled: false,
    pluginId,
    restartRequired: false,
    reason: "activations-busy",
    note:
      `Nothing was removed: another Tovu process was writing this workspace's Agent Plugin activation record at the ` +
      `same moment, so '${pluginId}' was NOT uninstalled. Tell the user nothing was changed and to try again in a ` +
      "moment; if it keeps happening, the server log names the lock file.",
  };
}

async function snapshotTree(root: string): Promise<unknown> {
  const info = await stat(root);
  if (!info.isDirectory()) return { mode: info.mode & 0o777, bytes: await readFile(root) };
  const names = (await readdir(root)).sort();
  const entries = await Promise.all(names.map(async (name) => ({ name, tree: await snapshotTree(path.join(root, name)) })));
  return { mode: info.mode & 0o777, entries };
}

test("t91 R2: a lock already busy before the call still raises the confirmation dialog — preview takes no lock — and only refuses the actual delete on confirm", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-busy-preview");
    try {
      behavior = timeoutBehavior(9301);
      const { deps } = fakeDeps();
      const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
      const recorder = surfaceRecorder();

      const pending = findRegistration(deps, surfaceExchanges).handler(fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface });
      const surface = await waitForDialog(recorder.first, pending);
      const delivery = surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
      assert.equal(delivery.ok, true);

      const result = await pending;
      assert.deepEqual(result, busyOutput("operator-plugin"));
      assert.equal((await stat(installed.packageRoot)).isDirectory(), true, "the package must still be installed");
    } finally {
      behavior = realFsp.open;
    }
  });
});

test("t91 R2: a lock that goes busy while the dialog is open removes nothing on confirm, and the package survives", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-busy-confirm");
    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: "operator-plugin", enabled: true, actor: "op-1" });
    const packageBefore = await snapshotTree(installed.packageRoot);
    const activationsPath = path.join(workspaceLayout.root, "activations.json");
    const activationBefore = await readFile(activationsPath);
    const pluginPackagesDir = workspaceLayout.pluginPackagesDir({ pluginId: "operator-plugin" });
    assert.deepEqual(await readdir(pluginPackagesDir), [installed.archiveDigest]);
    try {
      const { deps } = fakeDeps();
      const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
      const recorder = surfaceRecorder();

      const pending = findRegistration(deps, surfaceExchanges).handler(fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface });
      const surface = await waitForDialog(recorder.first, pending);
      behavior = timeoutBehavior(9302);
      const delivery = surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
      assert.equal(delivery.ok, true);

      const result = await pending;
      assert.deepEqual(result, busyOutput("operator-plugin"));
      assert.equal((await stat(installed.packageRoot)).isDirectory(), true, "a busy delete must leave the package installed, with no staged/quarantined leftovers");
      assert.deepEqual(await snapshotTree(installed.packageRoot), packageBefore, "all package bytes, entries and permissions must survive rollback");
      assert.deepEqual(await readFile(activationsPath), activationBefore, "refusal must preserve the activation record byte for byte");
      assert.deepEqual(await readdir(pluginPackagesDir), [installed.archiveDigest], "no .uninstalling-* tree may remain");
    } finally {
      behavior = realFsp.open;
    }
  });
});

test("Layout B: a busy per-plugin state lock on confirm is a not-removed RESULT (plugin-busy), never an opaque thrown error, and the package survives", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-busy-state-lock");
    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    const pluginPackagesDir = workspaceLayout.pluginPackagesDir({ pluginId: "operator-plugin" });
    const packageBefore = await snapshotTree(installed.packageRoot);
    try {
      const { deps } = fakeDeps();
      const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
      const recorder = surfaceRecorder();

      const pending = findRegistration(deps, surfaceExchanges).handler(fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface });
      const surface = await waitForDialog(recorder.first, pending);
      behavior = timeoutBehavior(9303, ".plugin-state-operator-plugin.lock");
      const delivery = surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
      assert.equal(delivery.ok, true);

      assert.deepEqual(await pending, {
        uninstalled: false,
        cancelled: false,
        pluginId: "operator-plugin",
        restartRequired: false,
        reason: "plugin-busy",
        note:
          "Nothing was removed: another Tovu process was installing, updating or writing memory for 'operator-plugin' at the " +
          "same moment, so it was NOT uninstalled. Tell the user nothing was changed and to try again in a moment; if it " +
          "keeps happening, the server log names the lock file.",
      });
      assert.deepEqual(await snapshotTree(installed.packageRoot), packageBefore, "a busy state lock must leave every package byte in place");
      assert.deepEqual(await readdir(pluginPackagesDir), [installed.archiveDigest]);
    } finally {
      behavior = realFsp.open;
    }
  });
});

test("an unexpected failure of the confirmed delete propagates unchanged instead of being relabelled as bad input", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-unexpected-failure");
    const failure = new Error("disk failure while removing the package");
    const deps = testSiteLayoutContext({
      workspaceId: WORKSPACE_A,
      authorize: async () => ({ allowed: true, reason: "matched" }),
      uninstallAgentPlugin: async () => { throw failure; },
    }) as AgentPluginUninstallToolDeps;
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const recorder = surfaceRecorder();
    const pending = findRegistration(deps, surfaceExchanges).handler(fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface });
    const surface = await waitForDialog(recorder.first, pending);
    assert.equal(surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID }).ok, true);
    await assert.rejects(pending, (error: unknown) => error === failure);
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true, "the package must still be installed");
  });
});

test("a run aborted while the human was confirming removes nothing and reports the uninstall as abandoned", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-aborted-confirm");
    let uninstallCalls = 0;
    const deps = testSiteLayoutContext({
      workspaceId: WORKSPACE_A,
      authorize: async () => ({ allowed: true, reason: "matched" }),
      uninstallAgentPlugin: async (...args: Parameters<typeof lifecycle.uninstallAgentPlugin>) => { uninstallCalls++; return lifecycle.uninstallAgentPlugin(...args); },
    }) as AgentPluginUninstallToolDeps;
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const recorder = surfaceRecorder();
    const controller = new AbortController();
    const ctx = { ...fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), signal: controller.signal };
    const pending = findRegistration(deps, surfaceExchanges).handler(ctx, { emitSurface: recorder.emitSurface });
    const surface = await waitForDialog(recorder.first, pending);
    const exchangeId = exchangeIdFromSurface(surface);
    surfaceExchanges.deliver({ exchangeId, params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
    controller.abort();
    const result = await pending as { uninstalled: boolean };
    assert.equal(result.uninstalled, false);
    assert.equal(uninstallCalls, 0, "an aborted run must not reach the delete");
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true, "the package must still be installed");
  });
});

test("a run aborted during the post-confirmation permission re-check removes nothing and reports it abandoned", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-aborted-recheck");
    const controller = new AbortController();
    let authorizeCalls = 0;
    let uninstallCalls = 0;
    const deps = testSiteLayoutContext({
      workspaceId: WORKSPACE_A,
      // The second check is the one `run` makes after the human confirmed; the run is cancelled meanwhile.
      authorize: async () => { if (++authorizeCalls === 2) controller.abort(); return { allowed: true, reason: "matched" }; },
      uninstallAgentPlugin: async (...args: Parameters<typeof lifecycle.uninstallAgentPlugin>) => { uninstallCalls++; return lifecycle.uninstallAgentPlugin(...args); },
    }) as AgentPluginUninstallToolDeps;
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const recorder = surfaceRecorder();
    const ctx = { ...fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), signal: controller.signal };
    const pending = findRegistration(deps, surfaceExchanges).handler(ctx, { emitSurface: recorder.emitSurface });
    const surface = await waitForDialog(recorder.first, pending);
    surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
    const result = await pending as { uninstalled: boolean; confirmed?: boolean; reason?: string };
    assert.equal(result.uninstalled, false);
    assert.equal(result.reason, "abandoned");
    assert.equal(uninstallCalls, 0);
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true, "the package must still be installed");
  });
});

test("a busy uninstall can be retried after the lock is released and removes the preserved package", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-busy-retry");
    const before = await snapshotTree(installed.packageRoot);
    try {
      for (const busy of [true, false]) {
        behavior = busy ? timeoutBehavior(9304) : realFsp.open;
        const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
        const recorder = surfaceRecorder();
        const pending = findRegistration(fakeDeps().deps, exchanges).handler(fakeCtx({ pluginId: "operator-plugin" }), { emitSurface: recorder.emitSurface });
        const surface = await waitForDialog(recorder.first, pending);
        assert.equal(exchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID }).ok, true);
        const result = await pending;
        if (busy) {
          assert.deepEqual(result, busyOutput("operator-plugin"));
          assert.deepEqual(await snapshotTree(installed.packageRoot), before);
        } else {
          const output = result as { uninstalled: boolean; removedDigests: readonly string[] };
          assert.equal(output.uninstalled, true);
          assert.deepEqual(output.removedDigests, [installed.archiveDigest]);
          await assert.rejects(stat(installed.packageRoot), { code: "ENOENT" });
        }
      }
    } finally {
      behavior = realFsp.open;
    }
  });
});
