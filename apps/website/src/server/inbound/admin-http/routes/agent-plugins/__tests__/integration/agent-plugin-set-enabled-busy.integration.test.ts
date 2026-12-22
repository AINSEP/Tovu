import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";
import { resolveSiteRoot } from "#src/platform/site-dir/index";
import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createNoopTracker } from "@jini-ai/diagnostics/observability";
import { testSiteLayoutContext, deferredTestAgentPluginLayout } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort } from "../../../../../../../features/agent-plugins/lifecycle.js";
import type { AgentPluginsRouteDeps } from "../../deps.js";

/**
 * @file C2 busy-mapping proof for `AGENT_PLUGIN_SET_ENABLED` (t91 R2, 2026-09-16): when another
 * Tovu process holds the cross-process `activations.json` write lock and the wait times out, the
 * PATCH must return 409 `AGENT_PLUGIN_ACTIVATIONS_BUSY` — the same 409 shape the sibling
 * `agent-plugin-set-enabled.integration.test.ts` already proves for the UNREADABLE case — never an
 * opaque 500, and nothing is written.
 *
 * Formerly mocked `@jini-ai/platform/fs/file-lock`'s `withFileLock` to throw a real `FileLockTimeoutError`
 * instantly rather than forcing real cross-process contention: the real lock's own correctness is
 * `activation-cross-process-writes.integration.test.ts`'s job; this file only proves the mapping
 * from that failure to this route's response. Same mock-before-any-real-import idiom as
 * `activation-lock-busy.unit.test.ts` — `mock.module()` is registered, with the real module's own
 * exports spread through it, before `activation.js`/`set-enabled.js`/the route module are ever
 * imported, and each is imported only once, dynamically, because `mock.module()` cannot
 * retroactively rebind a specifier a module already resolved at its first load. That historical
 * module replacement is now DI into the owner: the real lock/write/error-mapping path still runs.
 */

// The lock error classes live in core's runtime contract; platform keeps the filesystem lock itself.
const { FileLockTimeoutError } = await import("@jini-ai/core/contracts/runtime");

const realFsp = await import("node:fs/promises");
let behavior: typeof realFsp.open = realFsp.open;
const { createTovuAgentPluginLifecycle, installAgentPlugin } = await import("../../../../../../../features/agent-plugins/lifecycle.js");
const lifecycle = createTovuAgentPluginLifecycle({ layout: deferredTestAgentPluginLayout }, { bundledSourceRoot: bundledAgentPluginsDir(),
  filesystem: { ...realFsp, open: (...args) => behavior(...args) },
});
const { resolveAgentPluginLayout } = await import("#src/features/agent-plugins/layout");
const { readAgentPluginActivations } = (await import("#src/features/agent-plugins/activation-effects")).agentPluginActivations;
const { forceRemove } = await import("#src/features/agent-plugins/__tests__/fixtures/force-remove");
const { createRouteDeps } = await import("#src/server/runtime/composition/app");
const { registerAuthRoutes, requireAdminSession } = await import("#src/server/inbound/admin-http/dev-auth");
const { bootAuthenticated } = await import("#src/server/__tests__/helpers/http-test-server");
const { registerAgentPluginSetEnabledRoute } = await import("#src/server/runtime/composition/modules/agent-plugins-routes");

const WORKSPACE_A = "workspace-local";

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
  } as AgentPluginArchiveEntry;
}

function manifestJson(name: string): string {
  return JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, version: "1.0.0" });
}

async function withAgentPluginsDir<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-agent-plugin-set-enabled-busy-test-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    return await fn();
  } finally {
    behavior = realFsp.open;
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await forceRemove(dir);
  }
}

async function installReal(pluginId: string, archiveSeed: string) {
  const entries: AgentPluginArchiveEntry[] = [
    fileEntry("plugin.json", manifestJson(pluginId)),
    fileEntry(`skills/${pluginId}/SKILL.md`, `# ${pluginId}\n`),
  ];
  const archive = new Uint8Array(Buffer.from(archiveSeed));
  const digest = createHash("sha256").update(archive).digest("hex");
  return installAgentPlugin({
    archive,
    expectedSha256: digest,
    archiveReader: reader(entries),
    layout: resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }),
    workspaceId: WORKSPACE_A,
  });
}

function buildTestApp(): { app: express.Express } {
  const baseDeps = createRouteDeps();
  const routeDeps: AgentPluginsRouteDeps = testSiteLayoutContext({
    tracker: createNoopTracker({}),
    workspaceId: baseDeps.workspaceId,
    authorize: baseDeps.authorize,
    clock: baseDeps.clock,
    externalMcpServerRepo: baseDeps.externalMcpServerRepo,
    siteAssistantSecretSealer: baseDeps.siteAssistantSecretSealer,
    siteAssistantSecretKeyring: baseDeps.siteAssistantSecretKeyring,
    setAgentPluginEnabled: lifecycle.setAgentPluginEnabled,
  });

  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps: baseDeps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(baseDeps));
  registerAgentPluginSetEnabledRoute({ errors: createRouteIncidentReporter().errors, app, deps: routeDeps });
  return { app };
}

function patch(baseUrl: string, cookie: string, pluginId: string, body: unknown) {
  return fetch(`${baseUrl}/api/admin/v1/workspaces/${WORKSPACE_A}/agent-plugins/${encodeURIComponent(pluginId)}`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function timeoutBehavior(pid: number): typeof behavior {
  return async (...args) => {
    const lockPath = String(args[0]);
    if (path.basename(lockPath) !== "activations.json.lock") return realFsp.open(...args);
    const holder = { pid, hostname: "otherhost", token: "t", acquiredAt: new Date().toISOString() };
    throw new FileLockTimeoutError({ lockPath, holder, waitedMs: 15_000 });
  };
}

test("AGENT_PLUGIN_SET_ENABLED: another process holding the write lock is 409 AGENT_PLUGIN_ACTIVATIONS_BUSY — nothing is written, no host or lock path leaks", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-busy-a");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    behavior = timeoutBehavior(9101);

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "site-compliance", { enabled: true });

    assert.equal(response.status, 409);
    const body = (await response.json()) as { error: string; code: string };
    assert.equal(body.code, "AGENT_PLUGIN_ACTIVATIONS_BUSY");
    assert.equal(
      body.error,
      "Another Tovu process was changing this workspace's Agent Plugin activation record at the same moment, so " +
        "nothing was changed. Try again; if this keeps happening, the server log names the lock file. (error ERR-7E57-0000-0000-0000)",
    );
    assert.equal(JSON.stringify(body).includes(workspaceRoot), false, "the 409 body must carry no host path");
    assert.equal(JSON.stringify(body).includes("activations.json.lock"), false, "the 409 body must not name the lock file");

    const persisted = await readAgentPluginActivations({ workspaceRoot: workspaceRoot });
    assert.equal(persisted.plugins["site-compliance"], undefined, "a busy write must leave no activation record behind");
  });
});

test("AGENT_PLUGIN_SET_ENABLED: a lock lost right before commit is also 409 AGENT_PLUGIN_ACTIVATIONS_BUSY, not a 500", async (t) => {
  await withAgentPluginsDir(async () => {
    await installReal("site-compliance", "seed-set-enabled-busy-b");
    const workspaceRoot = resolveAgentPluginLayout({ siteDir: process.env.TOVU_AGENT_PLUGINS_DIR ?? resolveSiteRoot() }).forWorkspace({ workspaceId: WORKSPACE_A }).root;
    behavior = async (...args) => {
      const handle = await realFsp.open(...args);
      const target = String(args[0]);
      if (path.basename(target).startsWith("activations.json.tmp-")) {
        const close = handle.close.bind(handle);
        // Remove real ownership before the owner's assertHeld() can authorize publication.
        handle.close = async () => {
          await close();
          await realFsp.rm(path.join(path.dirname(target), "activations.json.lock"));
        };
      }
      return handle;
    };

    const { baseUrl, cookie } = await bootAuthenticated(buildTestApp().app, t);
    const response = await patch(baseUrl, cookie, "site-compliance", { enabled: false });

    assert.equal(response.status, 409);
    assert.equal(((await response.json()) as { code: string }).code, "AGENT_PLUGIN_ACTIVATIONS_BUSY");
  });
});
