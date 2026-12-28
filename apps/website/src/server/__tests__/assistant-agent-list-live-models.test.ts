import { createRouteIncidentReporter } from "./helpers/route-incident-reporter.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import { AGENT_DEFS, createNativeAgentRuntime, type DetectedAgent } from "@jini-ai/agent-runtime";
import { createAssistantAgentInventory } from "../../assistant/agents.js";

import { AGENT_DAEMON_TOKEN_ENV_VAR, setExecutionCredential } from "../../assistant/index.js";
import { startTestServer, loginAsOwner, loginAsBarePrincipal } from "./helpers/http-test-server.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file Route-level coverage for `respondWithEnrichedAgentList` (`server/runtime/composition/modules/assistant.ts`) —
 * the `GET /api/agents` / `POST /api/agents/rescan` handler that replaced the raw streaming
 * `proxyPassthrough` for those two routes. Complements `live-model-cache.test.ts` (which proves the
 * credential/cache/union logic in isolation) by proving the wiring: the real session-authenticated
 * principal and workspace id reach `getLiveClaudeModels`, only the `claude` entry is touched, and a
 * daemon-provided entry with no matching credential is relayed byte-identical.
 *
 * Mirrors `assistant-proxy-routes.test.ts`'s stand-in-daemon harness (same `JINI_AGENT_DAEMON_URL`
 * env-var-before-first-import constraint — see that file's own doc), but the stand-in here answers
 * the actual `{agents: AgentSummary[]}` shape `listAssistantAgents()` produces, not the runs-list
 * shape the sibling file uses.
 */

const CLAUDE_FALLBACK_MODELS = [
  { id: "default", label: "Default" },
  { id: "sonnet", label: "Sonnet (alias)" },
  { id: "opus", label: "Opus (alias)" },
  { id: "haiku", label: "Haiku (alias)" },
  { id: "claude-opus-5", label: "claude-opus-5" },
];
const CLAUDE_AGENT = {
  id: "claude",
  name: "Claude Code",
  available: true,
  supportsCustomModel: true,
  models: CLAUDE_FALLBACK_MODELS,
  modelsSource: "fallback",
};
/** A second, non-`claude` entry — every test asserts this one is relayed untouched, proving the
 *  enrichment step is scoped to `id === "claude"` and not applied blanket-wide. */
const CODEX_AGENT = {
  id: "codex",
  name: "Codex",
  available: true,
  supportsCustomModel: true,
  models: [{ id: "gpt-5-codex", label: "gpt-5-codex" }],
  modelsSource: "fallback",
};

let daemonRequestCount = 0;
const daemonEnvBefore = {
  url: process.env.JINI_AGENT_DAEMON_URL,
  token: process.env[AGENT_DAEMON_TOKEN_ENV_VAR],
};

async function startStandInDaemon(): Promise<{ origin: string; server: Server }> {
  const server = createServer((req, res) => {
    daemonRequestCount += 1;
    res.writeHead(200, { "content-type": "application/json" });
    // `?shapeMismatch=1` is a test-only escape hatch (real `@jini-ai/http-kit` routes never answer
    // this shape) for the "2xx but no agents array" test below — everything else always gets the
    // normal shape.
    if ((req.url ?? "").includes("shapeMismatch=1")) {
      res.end(JSON.stringify({ unexpected: "shape", note: "not an agents array" }));
      return;
    }
    res.end(JSON.stringify({ agents: [CLAUDE_AGENT, CODEX_AGENT] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, server };
}

/** A stand-in Anthropic-shaped `/v1/models` endpoint for the "credential present" tests. Real
 *  loopback HTTP, not a mock — `validateBaseUrlResolved` short-circuits DNS for 127.0.0.1, so this
 *  needs no network/DNS injection (same pattern `live-model-cache.test.ts` uses). */
async function startProviderServer(): Promise<{ baseUrl: string; server: Server; requestCount: () => number }> {
  let count = 0;
  const server = createServer((req, res) => {
    count += 1;
    if (req.method !== "GET" || req.url !== "/v1/models?limit=1000" || req.headers["x-api-key"] !== "sk-ant-test-key" || req.headers["anthropic-version"] !== "2023-06-01") {
      res.writeHead(401);
      res.end("unexpected models request");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "claude-opus-5-20260101", display_name: "Claude Opus 5 (2026-01-01)" }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, server, requestCount: () => count };
}

let harnessPromise: Promise<{
  buildApp: () => { app: express.Express; deps: import("../routes/types.js").RouteDeps };
  daemon: Server;
}> | null = null;
function harness() {
  harnessPromise ??= (async () => {
    const { origin, server } = await startStandInDaemon();
    process.env.JINI_AGENT_DAEMON_URL = origin;
    process.env[AGENT_DAEMON_TOKEN_ENV_VAR] = "f".repeat(64);

    const { createRouteDeps } = await import("../runtime/composition/app.js");
    const { createAssistantModule } = await import("../runtime/composition/modules/assistant.js");
    const { registerAuthRoutes } = await import("../inbound/admin-http/dev-auth.js");
    const { createSurfaceExchangeStore } = await import("@jini-ai/daemon/surface-exchanges");

    return {
      daemon: server,
      buildApp: () => {
        const deps = createRouteDeps();
        Object.assign(deps, { assistantAgentInventory: {
          ...deps.assistantAgentInventory,
          listAssistantAgents: async () => [CLAUDE_AGENT, CODEX_AGENT],
          rescanAssistantAgents: async () => [CLAUDE_AGENT, CODEX_AGENT],
        } });
        const app = express();
        app.use(express.json());
        registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
        createAssistantModule({ routeDeps: deps, byokSurfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }).registerRoutes?.({ app });
        return { app, deps };
      },
    };
  })();
  return harnessPromise;
}

async function bootProxy(t: import("node:test").TestContext) {
  const { buildApp } = await harness();
  const { app, deps } = buildApp();
  daemonRequestCount = 0;
  const baseUrl = await startTestServer(app, t);
  const cookie = await loginAsOwner(baseUrl);
  const me = (await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json()) as {
    user: { id: string };
  };
  return { baseUrl, cookie, deps, principalId: me.user.id };
}

test.after(async () => {
  try {
    const built = await harnessPromise;
    if (built) await new Promise<void>((resolve) => built.daemon.close(() => resolve()));
  } finally {
    if (daemonEnvBefore.url === undefined) delete process.env.JINI_AGENT_DAEMON_URL;
    else process.env.JINI_AGENT_DAEMON_URL = daemonEnvBefore.url;
    if (daemonEnvBefore.token === undefined) delete process.env[AGENT_DAEMON_TOKEN_ENV_VAR];
    else process.env[AGENT_DAEMON_TOKEN_ENV_VAR] = daemonEnvBefore.token;
  }
});

// Every boot builds fresh dependencies and an assistant module with its own discovery cache.

test("no stored admin credential leaves the API inventory byte-identical, including modelsSource", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/agents`, { headers: { cookie } });

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { agents: [CLAUDE_AGENT, CODEX_AGENT] });
  assert.equal(daemonRequestCount, 0, "availability must not contact the daemon");
});

test("an anthropic admin credential enriches only the claude entry, unioned with the fallback list", async (t) => {
  const { baseUrl, cookie, deps, principalId } = await bootProxy(t);
  const provider = await startProviderServer();
  t.after(() => new Promise<void>((resolve) => provider.server.close(() => resolve())));

  await setExecutionCredential(
    {
      repo: deps.adminExecutionCredentialRepo,
      sealer: deps.siteAssistantSecretSealer,
      keyring: deps.siteAssistantSecretKeyring,
      clock: deps.clock,
    },
    { workspaceId: deps.workspaceId, principalId, apiKey: "sk-ant-test-key", protocol: "anthropic", baseUrl: provider.baseUrl },
  );

  const res = await fetch(`${baseUrl}/api/agents`, { headers: { cookie } });
  const body = (await res.json()) as { agents: Array<{ id: string; models: unknown; modelsSource: string }> };

  const claude = body.agents.find((agent) => agent.id === "claude");
  const codex = body.agents.find((agent) => agent.id === "codex");
  assert.ok(claude, "expected a claude entry in the response");
  assert.equal(claude?.modelsSource, "live");
  assert.deepEqual(claude?.models, [
    ...CLAUDE_FALLBACK_MODELS,
    { id: "claude-opus-5-20260101", label: "Claude Opus 5 (2026-01-01)" },
  ]);
  assert.deepEqual(codex, CODEX_AGENT, "a non-claude entry must be relayed untouched");
  const otherCookie = await loginAsBarePrincipal(deps, baseUrl);
  const other = await fetch(`${baseUrl}/api/agents`, { headers: { cookie: otherCookie } });
  assert.equal(other.status, 200);
  assert.deepEqual(await other.json(), { agents: [CLAUDE_AGENT, CODEX_AGENT] }, "another principal cannot use the owner's credential or cached live models");
});

test("POST /api/agents/rescan shares GET /api/agents' enrichment and host cache", async (t) => {
  const { baseUrl, cookie, deps, principalId } = await bootProxy(t);
  const provider = await startProviderServer();
  t.after(() => new Promise<void>((resolve) => provider.server.close(() => resolve())));

  await setExecutionCredential(
    {
      repo: deps.adminExecutionCredentialRepo,
      sealer: deps.siteAssistantSecretSealer,
      keyring: deps.siteAssistantSecretKeyring,
      clock: deps.clock,
    },
    { workspaceId: deps.workspaceId, principalId, apiKey: "sk-ant-test-key", protocol: "anthropic", baseUrl: provider.baseUrl },
  );

  const listed = await fetch(`${baseUrl}/api/agents`, { headers: { cookie } });
  assert.equal(listed.status, 200);
  const listedBody = await listed.json();

  const res = await fetch(`${baseUrl}/api/agents/rescan`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: "{}",
  });
  const body = (await res.json()) as { agents: Array<{ id: string; modelsSource: string }> };

  const claude = body.agents.find((agent) => agent.id === "claude");
  assert.equal(claude?.modelsSource, "live", "rescan must go through the same enrichment as the GET route");
  assert.deepEqual(body, listedBody);
  assert.equal(provider.requestCount(), 1, "GET and rescan must reuse the module's discovery cache within the TTL");
});

test("availability ignores the daemon response shape and reads only the API inventory", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const response = await fetch(`${baseUrl}/api/agents?shapeMismatch=1`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { agents: [CLAUDE_AGENT, CODEX_AGENT] });
  assert.equal(daemonRequestCount, 0);
});

test("a site with no agent inventory answers 503 AGENT_DAEMON_UNAVAILABLE without contacting the daemon", async (t) => {
  const { baseUrl, cookie, deps } = await bootProxy(t);
  Object.assign(deps, { assistantAgentInventory: undefined });
  const response = await fetch(`${baseUrl}/api/agents`, { headers: { cookie } });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: { code: "AGENT_DAEMON_UNAVAILABLE", message: "the agent inventory is not configured" } });
  assert.equal(daemonRequestCount, 0);
});

for (const reason of ["not-executable", "shim-broken"] as const) {
  test(`agent list and rescan preserve the detector's ${reason} diagnosis instead of saying the CLI is missing`, async t => {
    const { baseUrl, cookie, deps } = await bootProxy(t);
    const def = AGENT_DEFS.find(agent => agent.id === "codex");
    assert.ok(def, 'the agent definition is listed');
    const message = reason === "not-executable"
      ? "Codex was found but is not executable. Restore its execute permission, then rescan."
      : "Codex was found but could not be launched. Repair its wrapper or shim, then rescan.";
    const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
    const inventory = createAssistantAgentInventory({ runtime, defs: [def], detector: async (): Promise<DetectedAgent[]> => [{
      ...def, available: false, models: def.fallbackModels, modelsSource: "fallback",
      diagnostics: [{ reason, severity: "error", message, fixActions: [{ kind: "rescan" }] }],
    }] });
    t.after(() => inventory.dispose({}));
    await inventory.listAssistantAgents({}, { waitForProbe: true });
    Object.assign(deps, { assistantAgentInventory: inventory });
    for (const path of ["/api/agents", "/api/agents/rescan"]) {
      const response = await fetch(`${baseUrl}${path}`, { method: path.endsWith("rescan") ? "POST" : "GET", headers: { cookie } });
      assert.equal(response.status, 200);
      const body = await response.json() as { agents: Array<{ available: boolean; diagnostic: string }> };
      assert.equal(body.agents.length, 1);
      assert.equal(body.agents[0]?.available, false);
      assert.equal(body.agents[0]?.diagnostic, message);
    }
    assert.equal(daemonRequestCount, 0, "CLI detection never wakes or contacts the daemon");
  });
}

test("a claude entry with no static models gets the live list alone, and a rejected live call logs one prefixed warning and keeps the fallback", async (t) => {
  const { baseUrl, cookie, deps, principalId } = await bootProxy(t);
  const provider = await startProviderServer();
  t.after(() => new Promise<void>((resolve) => provider.server.close(() => resolve())));
  const { models: _models, ...modelless } = CLAUDE_AGENT;
  Object.assign(deps, { assistantAgentInventory: { ...deps.assistantAgentInventory, listAssistantAgents: async () => [modelless, CODEX_AGENT] } });
  const credentialDeps = { repo: deps.adminExecutionCredentialRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock };
  await setExecutionCredential(credentialDeps,
    { workspaceId: deps.workspaceId, principalId, apiKey: "sk-ant-test-key", protocol: "anthropic", baseUrl: provider.baseUrl });

  const live = (await (await fetch(`${baseUrl}/api/agents`, { headers: { cookie } })).json()) as { agents: Array<{ id: string }> };
  assert.deepEqual(live.agents[0], { ...modelless, models: [{ id: "claude-opus-5-20260101", label: "Claude Opus 5 (2026-01-01)" }], modelsSource: "live" });

  // A second boot (fresh discovery cache) whose stored key the provider rejects.
  const second = await bootProxy(t);
  await setExecutionCredential({ repo: second.deps.adminExecutionCredentialRepo, sealer: second.deps.siteAssistantSecretSealer, keyring: second.deps.siteAssistantSecretKeyring, clock: second.deps.clock },
    { workspaceId: second.deps.workspaceId, principalId: second.principalId, apiKey: "sk-ant-wrong-key", protocol: "anthropic", baseUrl: provider.baseUrl });
  const warned = t.mock.method(console, "warn", () => undefined);
  const rejected = await fetch(`${second.baseUrl}/api/agents`, { headers: { cookie: second.cookie } });
  assert.deepEqual(await rejected.json(), { agents: [CLAUDE_AGENT, CODEX_AGENT] }, "a failed live call leaves the fallback list byte-identical");
  assert.equal(warned.mock.callCount(), 1);
  assert.match(String(warned.mock.calls[0].arguments[0]), /^\[assistant\] live Claude model discovery failed \(/);
});
