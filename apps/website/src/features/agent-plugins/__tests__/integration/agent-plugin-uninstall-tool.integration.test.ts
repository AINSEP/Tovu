import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";

// activation.ts was deleted; Jini owns the lifecycle, this host binding owns its effects.
import { agentPluginActivations } from "../../activation-effects.js";
const { readAgentPluginActivations, recordBundledAgentPluginIfAbsent, setAgentPluginActivation } = agentPluginActivations;
import assert from "node:assert/strict";
import { resolveSiteRoot } from "../../../../platform/site-dir/index.js";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createToolRegistry, ToolPermissionDeniedError, type SurfaceEmitter, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";

import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { resolveOperatorLocale } from "@jini-ai/core/operator-locale";
import { operatorLocaleLedger } from "../fixtures/operator-locale-ledger.js";


import { forceRemove } from "../fixtures/force-remove.js";
import { installAgentPlugin, type AgentPluginArchiveEntry, type AgentPluginArchiveReaderPort } from "../../lifecycle.js";
import { resolveAgentPluginLayout } from "../../layout.js";
import { pluginAgentToolCatalog } from "#src/features/plugin-runtime/plugin-host-copy";
import type { AgentPluginUninstallHostDeps as AgentPluginUninstallToolDeps } from "#src/server/runtime/composition/agent-plugin-uninstall-host";
import { buildPluginsUninstallRegistration } from "../fixtures/plugins-uninstall-registration.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file `plugins_uninstall`'s Agent Plugin family (`family: "agent-plugin"`) tool-boundary behavior: authorization, the held-open human
 * confirmation every delete sibling uses (`content_post_delete`, `media_trash_asset`), `ToolInputError`
 * re-classification of `uninstall.ts`'s own domain errors, and the actual on-disk effect — against
 * real installs through the production `installAgentPlugin` pipeline, the same idiom
 * `agent-plugin-search-tool.integration.test.ts` establishes for its own sibling tool. Complements
 * `__tests__/unit/uninstall.unit.test.ts`, which proves the domain function itself; this file proves
 * the SEAM around it. The route-level proof that a real Confirm/Cancel click is admitted lives in
 * `assistant/__tests__/mcp-ui-tool-calls-route.agent-plugins-uninstall.integration.test.ts`.
 *
 * RETARGETED (S4, 2026-09-24): this file used to prove the deleted standalone `agent_plugins_uninstall`
 * tool. Its handler moved to `uninstall-tool.ts` and is reached through `plugins_uninstall` with
 * `family: "agent-plugin"`, so the registration, the tool id and every input changed; the asserts moved.
 */

const WORKSPACE_A = "77777777-7777-4777-8777-777777777777";
const TOOL_ID = "plugins_uninstall";
const PRINCIPAL_ID = "principal-1";

function reader(entries: readonly AgentPluginArchiveEntry[]): AgentPluginArchiveReaderPort {
  return {
    async *entries() {
      yield* entries;
    },
  };
}

function fileEntry(entryPath: string, content: string): AgentPluginArchiveEntry {
  const bytes = Buffer.from(content, "utf8");
  return {
    kind: "file",
    entryPath,
    declaredSize: bytes.byteLength,
    executable: false,
    async *openReadStream() {
      yield bytes;
    },
  };
}

async function withAgentPluginsDir<T>(fn: (agentPluginsDir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-agent-plugin-uninstall-tool-test-"));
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
  const manifest = JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, version: "1.0.0", extensions: { tovu: { id: `test/${pluginId}`, provides: [] } } });
  const archive = new Uint8Array(Buffer.from(archiveSeed));
  const digest = createHash("sha256").update(archive).digest("hex");
  const entries = [fileEntry("plugin.json", manifest), fileEntry(`skills/${pluginId}/SKILL.md`, `# ${pluginId}\n`)];
  return installAgentPlugin({ archive, expectedSha256: digest, archiveReader: reader(entries), layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }), workspaceId });
}

/** Every call picks the Agent Plugin branch of `plugins_uninstall`; `family` is required. */
function fakeCtx(input: Record<string, unknown>, options: { emitSurface?: SurfaceEmitter; signal?: AbortSignal } = {}): ToolExecutionContext {
  return {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input: { family: "agent-plugin", ...input },
    signal: options.signal ?? new AbortController().signal,
  };
}

function fakeDeps(options: { allow?: boolean } = {}): { deps: AgentPluginUninstallToolDeps; authorizeCalls: Record<string, unknown>[] } {
  const allow = options.allow ?? true;
  const authorizeCalls: Record<string, unknown>[] = [];
  return {
    deps: testSiteLayoutContext({
      workspaceId: WORKSPACE_A,
      agentPluginLayout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
      preferences: { locale: async () => "en" },
      authorize: async (params: Record<string, unknown>) => {
        authorizeCalls.push(params);
        return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
      },
    }),
    authorizeCalls,
  };
}

function findRegistration(deps: AgentPluginUninstallToolDeps, surfaceExchanges: SurfaceExchangeStore = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })): ToolRegistration {
  return buildPluginsUninstallRegistration(deps, { surfaceExchanges });
}

/** Records every surface the handler emits. `first` resolves on the first one — the handler reads
 *  the disk before raising its dialog, so waiting one tick is not enough. */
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

function exchangeIdFromSurface(surface: unknown): string {
  const match = surfaceHtml(surface).match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

/** Waits for the dialog, or fails naming what the call did instead. Never rejects on its own, so a
 *  call that resolves later (after the answer) cannot surface as an unhandled rejection. */
async function waitForDialog(first: Promise<unknown>, pending: Promise<unknown>): Promise<unknown> {
  const settled = pending.then(
    (result) => ({ dialog: false as const, outcome: JSON.stringify(result) }),
    (error: unknown) => ({ dialog: false as const, outcome: String(error) }),
  );
  const winner = await Promise.race([first.then((surface) => ({ dialog: true as const, surface })), settled]);
  if (!winner.dialog) assert.fail(`the call settled without raising a confirmation dialog: ${winner.outcome}`);
  return winner.surface;
}

/** Raises the dialog, answers it the way the browser callback endpoint does, and returns the parked
 *  call's real result. */
async function answerDialog(
  registration: ToolRegistration,
  surfaceExchanges: SurfaceExchangeStore,
  pluginId: string,
  decision: "confirm" | "cancel",
): Promise<{ result: unknown; surface: unknown }> {
  const recorder = surfaceRecorder();
  const pending = registration.handler(fakeCtx({ pluginId }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface });
  const surface = await waitForDialog(recorder.first, pending);
  const delivery = surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
  assert.equal(delivery.ok, true, `the human's answer did not reach the parked call: ${JSON.stringify(delivery)}`);
  return { result: await pending, surface };
}

interface UninstallToolOutput {
  readonly uninstalled: boolean;
  readonly cancelled: boolean;
  readonly pluginId: string;
  readonly removedDigests?: readonly string[];
  readonly restartRequired: boolean;
  readonly reason?: string;
  readonly note: string;
}

test("the catalog's plugins_uninstall entry requires 'family' and 'pluginId', is classified deletes-durable-state, and says it asks the human", () => {
  const entry = pluginAgentToolCatalog.find((candidate) => candidate.name === TOOL_ID);
  assert.ok(entry);
  assert.equal(entry.name, TOOL_ID);
  assert.equal(entry.sideEffects, "deletes-durable-state");
  assert.equal(entry.authorization.permission, "admin.plugins.enable");
  assert.match(entry.description, /not reversible|NOT reversible|permanent/i);
  assert.match(entry.description, /ASKS THE HUMAN FIRST/);
  assert.doesNotMatch(entry.description, /does not raise its own confirmation dialog/);
  const schema = entry.inputSchema as { required: readonly string[] };
  assert.deepEqual([...schema.required].sort(), ["family", "pluginId"]);
});

test("checks admin.plugins.enable for this run's principal, scoped to this workspace", async () => {
  await withAgentPluginsDir(async () => {
    await installReal(WORKSPACE_A, "my-plugin", "archive-authz-check");
    const { deps, authorizeCalls } = fakeDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

    await answerDialog(findRegistration(deps, surfaceExchanges), surfaceExchanges, "my-plugin", "cancel");

    assert.ok(authorizeCalls.length >= 1);
    assert.equal(authorizeCalls[0]!.principalId, PRINCIPAL_ID);
    assert.equal(authorizeCalls[0]!.permission, "admin.plugins.enable");
    assert.equal(authorizeCalls[0]!.workspaceId, WORKSPACE_A);
  });
});

test("the dialog's memory choices are in the calling operator's saved admin language", async () => {
  await withAgentPluginsDir(async () => {
    await installReal(WORKSPACE_A, "my-plugin", "archive-locale");
    const { saveOperatorLocale, settingsRepo } = await operatorLocaleLedger(WORKSPACE_A);
    await saveOperatorLocale(PRINCIPAL_ID, "de");
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const { surface } = await answerDialog(findRegistration({ ...fakeDeps().deps, preferences: { locale: input => resolveOperatorLocale({ ...input, deps: { settingsRepo } }) } }, surfaceExchanges), surfaceExchanges, "my-plugin", "cancel");
    assert.match(surfaceHtml(surface), />Deinstallieren · Speicher behalten</);
    assert.match(surfaceHtml(surface), />Deinstallieren und Speicher löschen</);
  });
});

test("a denied principal is rejected before any dialog is raised, and nothing is removed from disk", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "my-plugin", "archive-denied");
    const { deps } = fakeDeps({ allow: false });
    const recorder = surfaceRecorder();

    await assert.rejects(() => findRegistration(deps).handler(fakeCtx({ pluginId: "my-plugin" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface }), /is not authorized for 'admin\.plugins\.enable'/);

    assert.equal(recorder.emitted.length, 0, "a denied principal must never have a dialog raised for them");
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
  });
});

test("an unknown pluginId is reclassified as ToolInputError before any dialog, not a redacted internal error", async () => {
  await withAgentPluginsDir(async () => {
    const { deps } = fakeDeps();
    const recorder = surfaceRecorder();
    await assert.rejects(
      () => findRegistration(deps).handler(fakeCtx({ pluginId: "does-not-exist" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface }),
      (error: unknown) => error instanceof Error && error.constructor.name === "ToolInputError" && /not installed/.test(error.message),
    );
    assert.equal(recorder.emitted.length, 0, "a refusal must not ask the human to confirm something that cannot happen");
  });
});

test("a bundled plugin is refused as ToolInputError before any dialog, naming plugins_set_enabled as the way to turn it off — and nothing is removed", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "site-compliance", "archive-bundled-tool");
    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    await recordBundledAgentPluginIfAbsent({ workspaceRoot: workspaceLayout.root, pluginId: "site-compliance" });
    const { deps } = fakeDeps();
    const recorder = surfaceRecorder();

    await assert.rejects(
      () => findRegistration(deps).handler(fakeCtx({ pluginId: "site-compliance" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface }),
      (error: unknown) =>
        error instanceof Error &&
        error.constructor.name === "ToolInputError" &&
        /bundled/i.test(error.message) &&
        /plugins_set_enabled with family 'agent-plugin'/.test(error.message),
    );

    assert.equal(recorder.emitted.length, 0);
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
  });
});

/** The path-free result `plugins_uninstall` (family agent-plugin) returns when this workspace's activations.json cannot be read. */
function activationsUnreadableOutput(pluginId: string): UninstallToolOutput {
  return {
    uninstalled: false,
    cancelled: false,
    pluginId,
    restartRequired: false,
    reason: "activations-unreadable",
    note:
      `Nothing was removed: this workspace's Agent Plugin activation record could not be read, so whether '${pluginId}' is ` +
      "bundled with Tovu cannot be established and it was NOT uninstalled. Tell the user an operator has to repair " +
      "activations.json first (the server log names the file and the fault); until then every Agent Plugin tool call in " +
      "this workspace is refused.",
  };
}

test("t91 §7.1: a corrupt activations.json reaches the model through the real executor as a path-free result, not an opaque INTERNAL_ERROR; the detail goes to console.warn", async (t) => {
  await withAgentPluginsDir(async (dir) => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-corrupt-preview");
    const activationsPath = path.join(resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root, "activations.json");
    await writeFile(activationsPath, "{ not json");
    const warnings: string[] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args.map(String).join(" ")));

    const registry = createToolRegistry({});
    registry.register(buildPluginsUninstallRegistration(fakeDeps().deps, { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }));
    const toolExecutor = createToolExecutor({ registry });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { run } = await lifecycle.start({ contextRef: "ctx-1" });
    const incidents = createRouteIncidentReporter();

    const wire = await delegatedToolExecuteRoute.handle({
      input: { runId: run.id, toolUseId: "tu-1", toolId: TOOL_ID, input: { family: "agent-plugin", pluginId: "operator-plugin" } },
      deps: { reportInternalError: incidents.reportInternalError, lifecycle, toolExecutor, resolvePrincipal: () => ({ id: PRINCIPAL_ID }) },
    });

    assert.ok(wire.ok, `the model must get a result it can relay, got ${JSON.stringify(wire)}`);
    assert.equal(wire.value.result.status, "completed");
    assert.deepEqual(wire.value.result.output, activationsUnreadableOutput("operator-plugin"));
    assert.equal(JSON.stringify(wire).includes(dir), false, "no host path may reach the model");
    assert.deepEqual(incidents.entries, [], "the route recorded no incident");
    assert.deepEqual(incidents.reports, [], "the route reported no incident");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /\[agent-plugins\] 'operator-plugin': plugins_uninstall \(family agent-plugin\) refused — agent-plugin activation: activations\.json is not valid JSON/);
    assert.ok((warnings[0] ?? "").includes(activationsPath), "the server log must name the file");
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
    assert.equal(await readFile(activationsPath, "utf8"), "{ not json");
  });
});

test("t91 §7.1: activations.json corrupted while the dialog is open: confirm removes nothing and returns the same path-free result", async (t) => {
  await withAgentPluginsDir(async (dir) => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-corrupt-confirm");
    const activationsPath = path.join(resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root, "activations.json");
    const { deps } = fakeDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const recorder = surfaceRecorder();
    const warnings: string[] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args.map(String).join(" ")));

    const pending = findRegistration(deps, surfaceExchanges).handler(fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface });
    const surface = await waitForDialog(recorder.first, pending);
    await writeFile(activationsPath, "[]");
    const delivery = surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
    assert.equal(delivery.ok, true);

    const out = await pending;
    assert.deepEqual(out, activationsUnreadableOutput("operator-plugin"));
    assert.equal(JSON.stringify(out).includes(dir), false);
    assert.equal(warnings.length, 1);
    assert.ok((warnings[0] ?? "").includes(activationsPath));
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
    assert.equal(await readFile(activationsPath, "utf8"), "[]");
  });
});

test("FAILS CLOSED: with no interactive confirmation channel (no emitSurface) nothing is removed", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-no-channel");
    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: "operator-plugin", enabled: true, actor: "op-1" });
    const { deps } = fakeDeps();

    await assert.rejects(() => findRegistration(deps).handler(fakeCtx({ pluginId: "operator-plugin" })), /no interactive confirmation channel/);

    assert.equal((await stat(installed.packageRoot)).isDirectory(), true, "an unconfirmable call must not delete anything");
    const activations = await readAgentPluginActivations({ workspaceRoot: workspaceLayout.root });
    assert.equal(activations.plugins["operator-plugin"]?.enabled, true, "the activation record must be untouched");
  });
});

test("the dialog names the plugin and its version, targets plugins_uninstall, and carries no host path", async () => {
  await withAgentPluginsDir(async (dir) => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-dialog-content");
    const { deps } = fakeDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

    const { surface } = await answerDialog(findRegistration(deps, surfaceExchanges), surfaceExchanges, "operator-plugin", "cancel");

    const html = surfaceHtml(surface);
    assert.match(html, /operator-plugin/);
    assert.match(html, /1\.0\.0/);
    assert.match(html, /plugins_uninstall/);
    assert.doesNotMatch(html, /agent_plugins_uninstall/);
    assert.equal(html.includes(installed.packageRoot), false, "the package root is a host path");
    assert.equal(html.includes(dir), false, "the agent-plugins directory is a host path");
  });
});

test("confirm: uninstalls — package root gone, activation record deleted, and the result says a restart is needed", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-happy-path");
    const sibling = await installReal(WORKSPACE_A, "sibling-plugin", "archive-sibling");
    const otherWorkspace = "78787878-7878-4787-8787-787878787878";
    const other = await installReal(otherWorkspace, "operator-plugin", "archive-other-workspace");
    const otherLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: otherWorkspace });
    await setAgentPluginActivation({ workspaceRoot: otherLayout.root, pluginId: "operator-plugin", enabled: true, actor: "op-other" });
    const otherBefore = await readAgentPluginActivations({ workspaceRoot: otherLayout.root });

    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: "operator-plugin", enabled: true, actor: "op-1" });
    const { deps } = fakeDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

    const { result } = await answerDialog(findRegistration(deps, surfaceExchanges), surfaceExchanges, "operator-plugin", "confirm");
    const out = result as UninstallToolOutput;

    assert.equal(out.uninstalled, true);
    assert.equal(out.cancelled, false);
    assert.equal(out.pluginId, "operator-plugin");
    assert.deepEqual(out.removedDigests, [installed.archiveDigest]);
    // The plugin's own agent_plugin_<id> tool is registered once at daemon boot with its guidance in
    // memory, so it keeps answering until a restart — "uninstalled" alone would mislead.
    assert.equal(out.restartRequired, true);
    assert.match(out.note, /restart/i);
    await assert.rejects(() => stat(installed.packageRoot), { constructor: Error, name: "Error", code: "ENOENT", message: `ENOENT: no such file or directory, stat '${installed.packageRoot}'` });

    const activations = await readAgentPluginActivations({ workspaceRoot: workspaceLayout.root });
    assert.equal("operator-plugin" in activations.plugins, false, "the activation record must be deleted, not tombstoned");
    assert.equal((await stat(sibling.packageRoot)).isDirectory(), true);
    assert.equal((await stat(other.packageRoot)).isDirectory(), true);
    assert.deepEqual(await readAgentPluginActivations({ workspaceRoot: otherLayout.root }), otherBefore);

  });
});

test("confirm: the result note says the plugin's provisioned external MCP connections were NOT removed", async () => {
  await withAgentPluginsDir(async () => {
    await installReal(WORKSPACE_A, "operator-plugin", "archive-note-mcp");
    const { deps } = fakeDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

    const { result } = await answerDialog(findRegistration(deps, surfaceExchanges), surfaceExchanges, "operator-plugin", "confirm");
    const out = result as UninstallToolOutput;

    assert.equal(out.uninstalled, true);
    assert.equal(
      out.note,
      "Uninstalled. Its files and activation record are gone, new runs no longer load it, and its own agent_plugin_<id> " +
        "tool stops running immediately — every call is refused from now on, with no restart needed. That tool does stay " +
        "LISTED in this already-running daemon until Tovu restarts, so tell the user it may still appear in tool listings " +
        "until then, and that calling it will simply be denied. Uninstalling does NOT remove any external MCP server " +
        "connection the plugin set up: if an operator turned one on, its mcp__<server>__* tools keep working until that " +
        "connection is disabled or deleted under Integrations → External MCP.",
    );
  });
});

test("cancel: nothing is removed and the result reports the cancellation, not an error", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-cancel");
    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: "operator-plugin", enabled: true, actor: "op-1" });
    const { deps } = fakeDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

    const { result } = await answerDialog(findRegistration(deps, surfaceExchanges), surfaceExchanges, "operator-plugin", "cancel");
    const out = result as UninstallToolOutput;

    assert.equal(out.uninstalled, false);
    assert.equal(out.cancelled, true);
    assert.equal(out.restartRequired, false);
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
    const activations = await readAgentPluginActivations({ workspaceRoot: workspaceLayout.root });
    assert.equal(activations.plugins["operator-plugin"]?.enabled, true);
  });
});

test("an archive installed for the same id while the dialog is open: confirm removes NOTHING and the result says it changed", async () => {
  await withAgentPluginsDir(async () => {
    const first = await installReal(WORKSPACE_A, "operator-plugin", "archive-changed-a");
    const { deps } = fakeDeps();
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const recorder = surfaceRecorder();

    const pending = findRegistration(deps, surfaceExchanges).handler(fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface }), { emitSurface: recorder.emitSurface });
    const surface = await waitForDialog(recorder.first, pending);
    const second = await installReal(WORKSPACE_A, "operator-plugin", "archive-changed-b");
    // Installing an accepted revision prunes its predecessor; uninstall must preserve the revision
    // that arrived after confirmation, rather than require the installer to retain obsolete files.
    await assert.rejects(() => stat(first.packageRoot), { code: "ENOENT" });
    const delivery = surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID });
    assert.equal(delivery.ok, true);
    const out = (await pending) as UninstallToolOutput;

    assert.deepEqual(out, {
      uninstalled: false,
      cancelled: false,
      pluginId: "operator-plugin",
      restartRequired: false,
      reason: "changed-since-confirmation",
      note:
        "'operator-plugin' changed after the user was asked: the installed archives are no longer the ones the confirmation showed. " +
        "Nothing was removed. Call plugins_uninstall again with family 'agent-plugin' so the user can review and confirm what is installed now.",
    });
    await assert.rejects(() => stat(first.packageRoot), { code: "ENOENT" });
    assert.equal((await stat(second.packageRoot)).isDirectory(), true);
  });
});

test("a run that ends while the dialog is open closes it, reports 'abandoned', and removes nothing", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-abandoned");
    const { deps } = fakeDeps();
    const controller = new AbortController();
    const recorder = surfaceRecorder();

    const pending = findRegistration(deps).handler(fakeCtx({ pluginId: "operator-plugin" }, { emitSurface: recorder.emitSurface, signal: controller.signal }), { emitSurface: recorder.emitSurface });
    await waitForDialog(recorder.first, pending);
    controller.abort();
    const out = (await pending) as UninstallToolOutput;

    assert.equal(out.uninstalled, false);
    assert.equal(out.cancelled, false);
    assert.equal(out.reason, "abandoned");
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
  });
});

test("an interrupted update waiting for boot recovery refuses the uninstall as a path-free update-pending result, removing nothing", async () => {
  await withAgentPluginsDir(async (dir) => {
    const installed = await installReal(WORKSPACE_A, "pending-plugin", "archive-update-pending");
    const pluginRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).pluginRootDir({ pluginId: "pending-plugin" });
    await writeFile(path.join(pluginRoot, "update-journal.json"), JSON.stringify({
      schemaVersion: 1, state: "pending", transactionId: "tx-1", pluginId: "pending-plugin", actor: PRINCIPAL_ID, enabled: false,
      fromDigest: installed.archiveDigest, toDigest: "f".repeat(64), settingsSnapshot: { keys: [] }, startedAt: new Date(0).toISOString(),
    }));
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const { result } = await answerDialog(findRegistration(fakeDeps().deps, surfaceExchanges), surfaceExchanges, "pending-plugin", "confirm");
    const output = result as UninstallToolOutput & { code: string };
    assert.equal(output.uninstalled, false);
    assert.equal(output.reason, "update-pending");
    assert.equal(output.code, "PLUGIN_UPDATE_PENDING");
    assert.match(output.note, /restart Tovu/);
    assert.equal(JSON.stringify(output).includes(dir), false);
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
  });
});

test("an unreadable update recovery record refuses the uninstall with a manual-repair note, never 'restart', removing nothing", async () => {
  await withAgentPluginsDir(async (dir) => {
    const installed = await installReal(WORKSPACE_A, "broken-journal", "archive-update-invalid");
    const pluginRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).pluginRootDir({ pluginId: "broken-journal" });
    await writeFile(path.join(pluginRoot, "update-journal.json"), JSON.stringify({ schemaVersion: 99 }));
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const { result } = await answerDialog(findRegistration(fakeDeps().deps, surfaceExchanges), surfaceExchanges, "broken-journal", "confirm");
    const output = result as UninstallToolOutput & { code: string };
    assert.equal(output.uninstalled, false);
    assert.equal(output.code, "UPDATE_JOURNAL_INVALID");
    assert.match(output.note, /needs manual repair \(UPDATE_JOURNAL_INVALID\); restarting Tovu will not fix it/);
    assert.doesNotMatch(output.note, /restart Tovu \(recovery runs at start\)/);
    assert.equal(JSON.stringify(output).includes(dir), false);
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
  });
});

test("permission revoked while the uninstall dialog is open refuses confirm and preserves the package and activation", async () => {
  await withAgentPluginsDir(async () => {
    const installed = await installReal(WORKSPACE_A, "operator-plugin", "archive-revoked-permission");
    const workspaceLayout = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A });
    await setAgentPluginActivation({ workspaceRoot: workspaceLayout.root, pluginId: "operator-plugin", enabled: true, actor: "operator-1" });
    const before = await readAgentPluginActivations({ workspaceRoot: workspaceLayout.root });
    let allowed = true;
    const deps = { ...fakeDeps().deps, authorize: async () => ({ allowed, reason: allowed ? "matched" : "insufficient_permission" }) };
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const recorder = surfaceRecorder();
    const pending = findRegistration(deps, surfaceExchanges).handler(fakeCtx({ pluginId: "operator-plugin" }), { emitSurface: recorder.emitSurface });
    const surface = await waitForDialog(recorder.first, pending);
    allowed = false;
    // Attach the rejection assertion before delivering, so refusal cannot become an unhandled rejection.
    const refused = assert.rejects(pending, {
      constructor: ToolPermissionDeniedError, permission: "admin.plugins.enable", reason: "insufficient_permission",
      message: "principal 'principal-1' is not authorized for 'admin.plugins.enable' (insufficient_permission)",
    });
    assert.equal(surfaceExchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), params: { decision: "confirm" }, principalId: PRINCIPAL_ID }, { toolId: TOOL_ID }).ok, true);
    await refused;
    assert.equal((await stat(installed.packageRoot)).isDirectory(), true);
    assert.deepEqual(await readAgentPluginActivations({ workspaceRoot: workspaceLayout.root }), before);
  });
});
