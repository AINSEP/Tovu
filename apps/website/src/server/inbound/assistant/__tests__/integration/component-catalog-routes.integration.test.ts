import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import * as path from "node:path";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { ensureToolExecToken } from "#src/assistant/daemon-access";
import { bootSite } from "#src/server/__tests__/helpers/unrun-site-boot";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { catalogAgentEnvironment, catalogRunCredential, startCatalogRun } from "./component-catalog-run.fixture.js";

const require = createRequire(import.meta.url);

/**
 * @file `GET /api/components/search` and `GET /api/components/:id`, exercised over a real HTTP
 * socket against the real agent daemon entry point (`agent-daemon-server.ts`), not a fake
 * stand-in.
 *
 * Why this exists: `componentCatalogRoutes({ deps: { catalog: buildComponentCatalogQuery() },
 * host })` reads as correctly wired, but so did the sibling `toolCatalogRoutes` call right
 * above it — which turned out to be silently unmounted for weeks (see the doc comment above both
 * calls in `agent-daemon-server.ts`). `daemon-boots.integration.test.ts` proves the real process
 * starts and listens, but asserts nothing about any individual route actually answering a request.
 * This file closes that gap for the component catalog specifically: real process, real port, real
 * bearer token, real `Host` header satisfying `requireSameOrigin`, real response bodies.
 */

const DAEMON_ENTRY = path.resolve(import.meta.dirname, "../../agent-daemon-server.ts");
const TSX_LOADER = require.resolve("tsx");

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
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  assert.ok(address !== null && typeof address === "object", "expected an AddressInfo");
  const { port } = address;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

type CatalogDaemon = { child: ChildProcess; output: () => string };
type CatalogRequest = { baseUrl: string; authHeaders: { authorization: string } };

function spawnCatalogDaemon({ port, site, agent }: { port: number; site: Awaited<ReturnType<typeof bootSite>>; agent: ReturnType<typeof catalogAgentEnvironment> }, _optional = {}): CatalogDaemon {
  const child = spawn(process.execPath, ["--import", agent.credentialObserver, "--import", TSX_LOADER, DAEMON_ENTRY], {
    env: {
      ...childProcessCoverageEnv(WORKER_COVERAGE_DIR), ...agent.env,
      JINI_AGENT_DAEMON_PORT: String(port), TOVU_WORKSPACE: site.deps.workspaceId,
      // ADR-070: the real daemon attaches to this site's authenticated RPC and durable run store.
      TOVU_SITE_DIR: site.siteDir, TOVU_SITE_PROCESS_CWD: site.siteDir,
      TOVU_SITE_CALLBACK_ORIGIN: site.baseUrl, TOVU_TOOL_EXEC_TOKEN: ensureToolExecToken({}, {}),
      TOVU_DB: "memory", TOVU_AGENT_DAEMON_TOKEN: DAEMON_TOKEN,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  return { child, output: () => output };
}

async function waitForCatalogDaemon({ daemon }: { daemon: CatalogDaemon }, _optional = {}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(deadline); clearInterval(poll);
      daemon.child.off("exit", exited); daemon.child.off("error", failed);
      if (error) reject(error); else resolve();
    };
    const exited = () => finish(new Error(`The fixture daemon exited before listening: ${daemon.output()}`));
    const failed = (error: Error) => finish(error);
    const deadline = setTimeout(() => finish(new Error(`The fixture daemon did not listen before the deadline: ${daemon.output()}`)), 45_000);
    const poll = setInterval(() => { if (/listening on/i.test(daemon.output())) finish(); }, 50);
    daemon.child.once("exit", exited); daemon.child.once("error", failed);
  });
}

async function stopCatalogDaemon({ daemon, baseUrl, runId, principalId }: { daemon: CatalogDaemon; baseUrl: string; runId?: string; principalId: string }, _optional = {}): Promise<void> {
  try {
    if (runId) {
      const response = await fetch(`${baseUrl}/api/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST", headers: { authorization: `Bearer ${DAEMON_TOKEN}`, "x-tovu-principal-id": principalId }, signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, 200, await response.text());
    }
  } finally {
    if (daemon.child.exitCode === null && daemon.child.signalCode === null) {
      await new Promise<void>(resolve => {
        const timeout = setTimeout(() => daemon.child.kill("SIGKILL"), 10_000);
        daemon.child.once("exit", () => { clearTimeout(timeout); resolve(); });
        daemon.child.kill("SIGTERM");
      });
    }
  }
}

async function assertCatalogSearch({ baseUrl, authHeaders, output }: CatalogRequest & { output: string }, _optional = {}): Promise<Record<string, unknown>> {
  const searchRes = await fetch(`${baseUrl}/api/components/search?q=${encodeURIComponent("data table")}&limit=5`, {
    headers: authHeaders,
  });
  const searchText = await searchRes.text();
  assert.equal(searchRes.status, 200, `search request failed:\n${searchText}\n\ndaemon output:\n${output}`);
  const searchBody = JSON.parse(searchText) as { hits: Array<Record<string, unknown>> };
  assert.ok(Array.isArray(searchBody.hits), "response must have a `hits` array");
  assert.ok(searchBody.hits.length > 0, "expected at least one hit for \"data table\"");

  const firstHit = searchBody.hits[0]!;
  assert.equal(typeof firstHit.id, "string");
  assert.equal(typeof firstHit.provider, "string");
  assert.ok(Array.isArray(firstHit.capabilities));
  assert.equal(typeof firstHit.score, "number");
  assert.ok(
    searchBody.hits.some((hit) => hit.id === "native.data-table" || hit.id === "shadcn.data-table"),
    `expected a known data-table manifest among the hits: ${JSON.stringify(searchBody.hits)}`,
  );

  return firstHit;
}

async function assertCatalogDescription({ baseUrl, authHeaders, firstHit }: CatalogRequest & { firstHit: Record<string, unknown> }, _optional = {}): Promise<void> {
  const describeRes = await fetch(`${baseUrl}/api/components/${encodeURIComponent(String(firstHit.id))}`, {
    headers: authHeaders,
  });
  const describeText = await describeRes.text();
  assert.equal(describeRes.status, 200, `describe request failed:\n${describeText}`);
  const describeBody = JSON.parse(describeText) as Record<string, unknown>;
  assert.equal(describeBody.id, firstHit.id);
  assert.equal(typeof describeBody.provider, "string");
  assert.ok(Array.isArray(describeBody.capabilities));
  assert.equal(typeof describeBody.propsSchema, "object");
  assert.ok(describeBody.propsSchema !== null, "propsSchema must be a real JSON-Schema object, not null");
  // Both data-table providers have this prop contract; an empty schema must not pass.
  assert.ok(firstHit.id === "native.data-table" || firstHit.id === "shadcn.data-table");
  const schema = describeBody.propsSchema as {
    type: string;
    required: string[];
    properties: Record<string, Record<string, unknown>>;
  };
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["columns", "rows"]);
  assert.deepEqual(schema.properties.columns, {
    type: "array",
    items: {
      type: "object",
      properties: { key: { type: "string" }, label: { type: "string" } },
      required: ["key", "label"],
      additionalProperties: false,
    },
    minItems: 1,
  });
  assert.equal(schema.properties.rows.type, "array");

}

async function assertToolCatalog({ baseUrl, authHeaders, firstHit }: CatalogRequest & { firstHit: Record<string, unknown> }, _optional = {}): Promise<void> {
  const toolSearchRes = await fetch(`${baseUrl}/api/tools/search?q=form&limit=5`, { headers: authHeaders });
  assert.equal(toolSearchRes.status, 200);
  const toolSearch = await toolSearchRes.json() as { hits: Array<{ id: string }> };
  assert.ok(toolSearch.hits.length > 0);
  const toolId = toolSearch.hits[0]!.id;
  const toolDescribeRes = await fetch(`${baseUrl}/api/tools/${encodeURIComponent(toolId)}`, { headers: authHeaders });
  assert.equal(toolDescribeRes.status, 200);
  assert.equal((await toolDescribeRes.json() as { id: string }).id, toolId);
  for (const route of ["/api/components/search?q=table", `/api/components/${firstHit.id}`, "/api/tools/search?q=form", `/api/tools/${toolId}`]) {
    const unauthenticated = await fetch(`${baseUrl}${route}`);
    assert.equal(unauthenticated.status, 401, `${route} must require the daemon token`);
    await unauthenticated.text();
  }

}

async function assertMissingComponent({ baseUrl, authHeaders }: CatalogRequest, _optional = {}): Promise<void> {
  const missingRes = await fetch(`${baseUrl}/api/components/no.such.component.xyz`, { headers: authHeaders });
  const missingText = await missingRes.text();
  assert.equal(missingRes.status, 404, `expected 404 for an unknown id, got ${missingRes.status}:\n${missingText}`);
  const missingBody = JSON.parse(missingText) as { error: { code: string } };
  assert.equal(missingBody.error.code, "NOT_FOUND");
}

test("the real daemon answers component-catalog search, describe, and a 404 over real HTTP", async (t) => {
  const port = await reserveFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const fixture = mkdtempSync(path.join(os.tmpdir(), "tovu-component-catalog-agent-"));
  const agent = catalogAgentEnvironment({ root: fixture });
  let daemon: CatalogDaemon | undefined, runId: string | undefined;
  let principalId = "";
  // Stop the daemon and its CLI before bootSite's later teardown closes the serving site.
  t.after(async () => {
    try { if (daemon) await stopCatalogDaemon({ daemon, baseUrl, runId, principalId }); }
    finally { rmSync(fixture, { recursive: true, force: true }); }
  });
  const site = await bootSite(t, "sqlite");
  principalId = await site.deps.ownerPrincipalId;
  daemon = spawnCatalogDaemon({ port, site, agent });
  await waitForCatalogDaemon({ daemon });
  runId = await startCatalogRun({ site, daemonUrl: baseUrl, daemonToken: DAEMON_TOKEN });
  const runToken = await catalogRunCredential({ file: agent.credentialFile });
  assert.notEqual(runToken, DAEMON_TOKEN);
  const authHeaders = { authorization: `Bearer ${runToken}` };
  const unbound = await fetch(`${baseUrl}/api/components/search?q=table`, { headers: { authorization: `Bearer ${DAEMON_TOKEN}` } });
  assert.equal(unbound.status, 404, "a boot-wide proxy credential must never expose the catalog");
  assert.deepEqual(await unbound.json(), { error: "a live run is required" });
  const firstHit = await assertCatalogSearch({ baseUrl, authHeaders, output: daemon.output() });
  await assertCatalogDescription({ baseUrl, authHeaders, firstHit });
  await assertToolCatalog({ baseUrl, authHeaders, firstHit });
  await assertMissingComponent({ baseUrl, authHeaders });
});
