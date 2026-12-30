import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import * as path from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";

import { ensureToolExecToken, RUN_PRINCIPAL_HEADER } from "#src/assistant/daemon-access";
import { resetExternalMcpRosterChangeListenersForTests } from "#src/assistant/external-mcp-roster-change";
import { RUN_FEDERATED_TOOLS_PATH } from "@jini-ai/daemon/http";
import { bootSite, expectJson, send } from "#src/server/__tests__/helpers/unrun-site-boot";
import { acceptToolRun } from "#src/server/runtime/composition/modules/__tests__/assistant-tool-exec.fixture";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

import { loadFactor } from "#src/cli/__tests__/helpers/spawned-serve-readiness";

const require = createRequire(import.meta.url);

/**
 * Real HTTP checks for standalone daemon component discovery. A daemon bearer can reach the
 * daemon but may not see a catalog without a live run. The scoped case queries shipped manifests
 * through the daemon's actual HTTP routes and the site's catalog callback.
 */
const DAEMON_ENTRY = path.resolve(import.meta.dirname, "../../agent-daemon-server.ts");
const TSX_LOADER = require.resolve("tsx");
const BRIDGE_EXECUTOR = path.resolve(import.meta.dirname, "fixtures/catalog-bridge-executor.ts");

/** See `daemon-boots.integration.test.ts`'s identical constant: the real daemon child process must
 * not dump its own V8 coverage profile into this runner's aggregation directory. */
const WORKER_COVERAGE_DIR = mkdtempSync(path.join(os.tmpdir(), "tovu-component-catalog-worker-coverage-"));
after(() => rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

const DAEMON_TOKEN = "c".repeat(64);

/** A port nothing else holds — see `daemon-boots.integration.test.ts`'s identical helper. */
async function reserveFreePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, resolve);
  });
  const address = probe.address();
  assert.ok(address !== null && typeof address === "object", "expected an AddressInfo");
  const { port } = address;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function waitForCatalogListener({ child, output }: { child: ChildProcessWithoutNullStreams; output: () => string }, _optional = {}) {
  const signal = AbortSignal.timeout(Math.ceil(45_000 * loadFactor()));
  // A bound socket is not enough. The daemon logs this only after the site scope has mounted.
  while (!output().includes("[agent-daemon] listening on")) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`The catalog daemon exited before mounting its site.\n${output()}`);
    await setTimeout(100, undefined, { signal }).catch(error => {
      throw new Error(`The catalog daemon did not mount its site before the test deadline.\n${output()}`, { cause: error });
    });
  }
}

function installLaunchProbe({ dir }: { dir: string }, _optional = {}) {
  // Launch planning looks for Claude on PATH. Only the harmless probe exists in this directory.
  const probe = process.platform === "win32"
    ? { name: "claude.cmd", source: "@echo off\r\nexit /b 0\r\n" }
    : { name: "claude", source: "#!/bin/sh\nexit 0\n" };
  writeFileSync(path.join(dir, probe.name), probe.source, { mode: 0o700 });
}

async function startCatalogDaemon({ t }: { t: TestContext }, { withBridge = false, activateAssistantFederation = false } = {}) {
  const port = await reserveFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const site = await bootSite(t, "sqlite", activateAssistantFederation ? { activateAssistantFederation: true } : {});
  const siteRpcToken = ensureToolExecToken({}, {});
  if (withBridge) installLaunchProbe({ dir: site.siteDir });

  const preload = withBridge ? ["--experimental-test-module-mocks", "--import", BRIDGE_EXECUTOR] : [];
  const child = spawn(process.execPath, ["--import", TSX_LOADER, ...preload, DAEMON_ENTRY], {
    env: {
      ...childProcessCoverageEnv(WORKER_COVERAGE_DIR),
      JINI_AGENT_DAEMON_PORT: String(port),
      TOVU_WORKSPACE: site.deps.workspaceId,
      // ADR-070: the standalone daemon binds exactly one serving site (scope key, callback origin, tool-exec
      // token) and reads that site's tool catalog at boot, so it is pointed at a real unrun site fixture.
      TOVU_SITE_DIR: site.siteDir,
      TOVU_SITE_PROCESS_CWD: site.siteDir,
      TOVU_SITE_CALLBACK_ORIGIN: site.baseUrl,
      TOVU_TOOL_EXEC_TOKEN: siteRpcToken,
      // Never touch the developer's real content.db.
      TOVU_DB: "memory",
      TOVU_AGENT_DAEMON_TOKEN: DAEMON_TOKEN,
      TOVU_DAEMON_LIFECYCLE_LOG: "on",
      ...(withBridge ? { HOME: site.siteDir, USERPROFILE: site.siteDir, PATH: site.siteDir,
        TOVU_AGENT_DAEMON_STANDALONE: "1" } : {}),
    },
    // IPC carries only the test's bridge handoff. The standalone flag keeps the real root scope.
    stdio: withBridge ? ["pipe", "pipe", "pipe", "ipc"] : "pipe",
  }) as ChildProcessWithoutNullStreams;
  let output = "";
  const remember = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-8_000); };
  child.stdout.on("data", remember);
  child.stderr.on("data", remember);
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit", { signal: AbortSignal.timeout(5_000) });
    child.kill("SIGKILL");
    await exited;
  });
  await waitForCatalogListener({ child, output: () => output });
  return { baseUrl, site, child, output: () => output };
}

test("the real daemon refuses discovery without a live run", async (t) => {
  const { baseUrl } = await startCatalogDaemon({ t });
  for (const route of ["/api/components/search?q=table", "/api/components/native.data-table", "/api/tools/search?q=form", "/api/tools/form"]) {
    const unauthenticated = await fetch(`${baseUrl}${route}`);
    assert.equal(unauthenticated.status, 401, `${route} must require a bearer credential`);
    await unauthenticated.text();

    // A daemon token is intentionally not a live run credential. Do not serve the site's catalog.
    const runless = await fetch(`${baseUrl}${route}`, { headers: { authorization: `Bearer ${DAEMON_TOKEN}` } });
    assert.equal(runless.status, 404, `${route} must require a live run`);
    assert.deepEqual(await runless.json(), { error: { code: "NOT_FOUND", message: "a live run is required" } });
  }
});

async function startLiveCatalogRun({ baseUrl, site, child, output }: Awaited<ReturnType<typeof startCatalogDaemon>>, _optional = {}) {
  const runId = "component-catalog-live";
  const principalId = await site.deps.ownerPrincipalId;
  await acceptToolRun({ deps: site.deps, runId, principalId });
  const ready = once(child, "message", { signal: AbortSignal.timeout(30_000) })
    .catch(error => { throw new Error(`the catalog test run did not reach its bridge executor. Daemon output:\n${output()}`, { cause: error }); });
  const response = fetch(`${baseUrl}/api/runs`, {
    method: "POST",
    headers: { authorization: `Bearer ${DAEMON_TOKEN}`, [RUN_PRINCIPAL_HEADER]: principalId, "content-type": "application/json" },
    body: JSON.stringify({ runId, contextRef: JSON.stringify({ prompt: "Inspect the component catalog", principalId,
      conversationId: `chat-${runId}`, assistantMessageId: `answer-${runId}` }) }),
    signal: AbortSignal.timeout(15_000),
  }).then(reply => expectJson<{ run: { id: string }; started: boolean }>(reply, 201));
  const [run, [bridge]] = await Promise.all([response, ready]);
  assert.equal(run.started, true);
  assert.equal(run.run.id, runId);
  assert.equal(bridge.runId, runId);
  assert.ok(typeof bridge.credential === "string" && bridge.credential !== DAEMON_TOKEN, "catalog must use a per-run credential");
  return { authorization: `Bearer ${bridge.credential}` };
}

test("the real daemon searches and describes the shipped data-table for a live run", async t => {
  const fixture = await startCatalogDaemon({ t }, { withBridge: true });
  const { baseUrl } = fixture;
  const headers = await startLiveCatalogRun(fixture);
  const search = await fetch(`${baseUrl}/api/components/search?q=data%20table&limit=5`, { headers });
  const { hits } = await expectJson<{ hits: { id: string; provider: string; score: number; capabilities: string[] }[] }>(search, 200);
  const table = hits.find(hit => hit.id === "native.data-table");
  assert.ok(table, "the shipped native.data-table manifest must be discoverable");
  assert.equal(table.provider, "native");
  assert.ok(table.score > 0);
  assert.ok(table.capabilities.includes("table"));

  const detail = await fetch(`${baseUrl}/api/components/${table.id}`, { headers });
  const entry = await expectJson<{ id: string; provider: string; propsSchema: { type: string; required: string[]; properties: Record<string, unknown> } }>(detail, 200);
  assert.equal(entry.id, table.id);
  assert.equal(entry.provider, table.provider);
  assert.equal(entry.propsSchema.type, "object");
  assert.deepEqual(entry.propsSchema.required, ["columns", "rows"]);
  assert.deepEqual(entry.propsSchema.properties.columns, {
    type: "array", minItems: 1,
    items: { type: "object", required: ["key", "label"], additionalProperties: false,
      properties: { key: { type: "string" }, label: { type: "string" } } },
  });
  assert.equal((entry.propsSchema.properties.rows as { type: string }).type, "array");
});

/** Let teardown stop the fixture even when the federation session remains cached. */
function makeEchoFixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tovu-echo-fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, "echo-server.mjs");
  const cli = pathToFileURL(require.resolve("@jini-ai/agent-runtime/eval/fake-mcp-cli")).href;
  writeFileSync(script, `
    import { existsSync } from "node:fs";
    import ${JSON.stringify(cli)};
    setInterval(() => { if (!existsSync(new URL(import.meta.url))) process.exit(0); }, 100).unref();
  `);
  return script;
}

test("a tool server connected after launch appears in the same live run", async t => {
  const script = makeEchoFixture(t);
  t.after(() => resetExternalMcpRosterChangeListenersForTests());
  const fixture = await startCatalogDaemon({ t }, { withBridge: true, activateAssistantFederation: true });
  const { baseUrl, site } = fixture;
  const headers = await startLiveCatalogRun(fixture);
  const readRoster = async () => expectJson<{ toolIds: string[] }>(
    await fetch(`${baseUrl}${RUN_FEDERATED_TOOLS_PATH}`, { headers }), 200);
  const toolId = "mcp__desk-echo__echo_marker";
  assert.ok(!(await readRoster()).toolIds.includes(toolId), "the server has not been connected");
  const saved = await send(site, "PUT", `${site.ws}/mcp-servers/desk-echo`, {
    label: "Desk echo", transport: "stdio", enabled: true, command: process.execPath,
    args: `"${script}"`,
    allowedToolNames: "echo_marker", writeAllowedToolNames: "echo_marker",
  });
  assert.ok(saved.ok, `the fixture connection was saved (HTTP ${saved.status})`);
  await saved.text();
  const deadline = AbortSignal.timeout(15_000);
  // The admin save returns while federation admits the new connection in the background.
  let roster = (await readRoster()).toolIds;
  while (!roster.includes(toolId) && !deadline.aborted) {
    await setTimeout(100);
    roster = (await readRoster()).toolIds;
  }
  const admissions = await send(site, "GET", `${site.ws}/mcp-servers/admissions`);
  assert.ok(roster.includes(toolId), `the live run should see the fixture tool; site admissions ${admissions.status}: ${await admissions.text()}`);
  const detail = await fetch(`${baseUrl}/api/tools/${toolId}`, { headers });
  assert.equal((await expectJson<{ id: string }>(detail, 200)).id, toolId, "publication resolves the newly admitted schema");
});
