import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import type { ExecutionCredentialPort, ResolvedProviderCredential } from "@jini-ai/agent-runtime/providers/credentials";
import type { AdminCommandSurface } from "#src/assistant/index";
import { assertRecordedIncidentId, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import express from "express";
import { createAdminCommandSurface } from "#src/assistant/index";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { createAutomaticPluginRuns } from "#src/features/agent-plugins/automatic-agent-plugins";
import { BYOK_TURN_PATH, createAssistantByokModule } from "../assistant-byok.js";
import { createRouteDeps } from "../../app.js";
import { FEDERATION_STILL_CONNECTING_NOTE, FEDERATION_TURN_WAIT_MS, SYSTEM_PREAMBLE, prepareByokTurnSetup } from "../assistant-byok-preflight.js";
import type { ByokTurnContext } from "../assistant-byok-turn.js";
import { readPlaybook } from "#src/assistant/playbook";
import { resolveAgentPluginRefs } from "#src/features/agent-plugins/lifecycle";

// Direct calls into the turn setup: the abort controller is the turn's own, so each cancellation
// window is entered deterministically instead of racing a real socket close.

const credential = { protocol: "anthropic", apiKey: "fake-one", model: "model-a" } as ResolvedProviderCredential;

function recordingResponse() {
  const answers: Array<{ status: number; body: unknown }> = [];
  let status = 200;
  const res = {
    locals: { principal: { id: "owner-1", kind: "user" } },
    status(code: number) { status = code; return res; },
    json(body: unknown) { answers.push({ status, body }); return res; },
  };
  return { res: res as unknown as Response, answers };
}

function surface({ ready, onFederation, refusalPrefix }: { ready?: Promise<void>; onFederation?: () => void; refusalPrefix?: () => string }) {
  const federationWaits: unknown[] = [];
  const toolSurface = {
    ...(ready ? { ready } : {}),
    awaitFederation: async (input: unknown) => { federationWaits.push(input); onFederation?.(); return { settled: true }; },
    ...(refusalPrefix ? { federation: { refusalPrefix } } : {}),
  } as unknown as AdminCommandSurface;
  return { toolSurface, federationWaits };
}

async function setup({ body, toolSurface, abort = new AbortController() }: { body: unknown; toolSurface: AdminCommandSurface; abort?: AbortController }) {
  const routeDeps = createRouteDeps();
  await routeDeps.identityReady;
  const resolved: Array<{ workspaceId: string; principalId: string }> = [];
  const credentialPort = { resolve: async ({ workspaceId, principalId }: { workspaceId: string; principalId: string }) => {
    resolved.push({ workspaceId, principalId });
    return credential;
  } } as unknown as ExecutionCredentialPort;
  const { res, answers } = recordingResponse();
  const context = { routeDeps, reporter: createRouteIncidentReporter().reporter, resolvedToolSurface: toolSurface,
    selectExecution: async () => ({ credentialPort, execute: async () => ({ stopReason: "stop" }) }),
    liveToolRuns: new Map() } as unknown as ByokTurnContext;
  const result = await prepareByokTurnSetup({ req: { body } as Request, res, context, abort });
  const playbook = await readPlaybook({ workspaceLayout: routeDeps.agentPluginLayout.forWorkspace({ workspaceId: routeDeps.workspaceId }), resolve: resolveAgentPluginRefs });
  return { result, answers, resolved, workspaceId: routeDeps.workspaceId, playbook };
}

const userTurn = { messages: [{ role: "user", content: "Hello there" }] };

test("a surface with no ready promise goes straight to the bounded federation wait and the preamble plus playbook", async () => {
  const { toolSurface, federationWaits } = surface({});
  const { result, answers, resolved, workspaceId, playbook } = await setup({ body: userTurn, toolSurface });
  assert.deepEqual(answers, []);
  assert.deepEqual(resolved, [{ workspaceId, principalId: "owner-1" }]);
  assert.deepEqual(federationWaits, [{ timeoutMs: FEDERATION_TURN_WAIT_MS }]);
  assert.equal(result?.system, `${SYSTEM_PREAMBLE}\n\n${playbook}`);
  assert.equal(result?.credential, credential);
  assert.deepEqual(result?.principal, { id: "owner-1" });
});

test("a browser that leaves while extension tools load gets no federation wait and no turn", async () => {
  const abort = new AbortController();
  const { toolSurface, federationWaits } = surface({});
  let loads = 0;
  // The turn reads `ready` only once its inputs resolved; leaving at that moment is the load window.
  Object.defineProperty(toolSurface, "ready", { get: () => { loads++; abort.abort(); return Promise.resolve(); } });
  const { result, answers } = await setup({ body: userTurn, toolSurface, abort });
  assert.equal(loads, 1);
  assert.equal(result, null);
  assert.deepEqual(answers, []);
  assert.deepEqual(federationWaits, []);
});

test("a browser that leaves while the system prompt is composed gets no turn", async () => {
  const abort = new AbortController();
  const prefixReads: string[] = [];
  const { toolSurface, federationWaits } = surface({ ready: Promise.resolve(), refusalPrefix: () => { prefixReads.push("read"); abort.abort(); return "PREFIX"; } });
  const { result, answers } = await setup({ body: userTurn, toolSurface, abort });
  assert.equal(result, null);
  assert.deepEqual(answers, []);
  assert.equal(federationWaits.length, 1);
  assert.deepEqual(prefixReads, ["read"]);
});

test("a browser that leaves while federation settles gets no prompt composition and no turn", async () => {
  const abort = new AbortController();
  const prefixReads: string[] = [];
  const { toolSurface, federationWaits } = surface({
    onFederation: () => abort.abort(),
    refusalPrefix: () => { prefixReads.push("read"); return "PREFIX"; },
  });

  const { result, answers } = await setup({ body: userTurn, toolSurface, abort });

  assert.equal(abort.signal.aborted, true);
  assert.deepEqual(federationWaits, [{ timeoutMs: 5_000 }]);
  assert.deepEqual(prefixReads, []);
  assert.equal(result, null);
  assert.deepEqual(answers, []);
});

test("an attachment reference the store does not hold is a 400 that asks to reattach", async () => {
  const { toolSurface, federationWaits } = surface({});
  const { result, answers } = await setup({ body: { ...userTurn, attachmentIds: ["att-missing"] }, toolSurface });
  assert.equal(result, null);
  assert.deepEqual(answers, [{ status: 400, body: { error: { code: "VALIDATION_ERROR", message: "Attachment is unavailable. Reattach it before sending." } } }]);
  assert.deepEqual(federationWaits, []);
});

test("picked folders that are not a list are a 400 before any credential is resolved", async () => {
  const { toolSurface, federationWaits } = surface({});
  const { result, answers, resolved } = await setup({ body: { ...userTurn, folders: "not-a-list" }, toolSurface });
  assert.equal(result, null);
  assert.deepEqual(answers, [{ status: 400, body: { error: { code: "VALIDATION_ERROR", message: "Invalid picked folders" } } }]);
  assert.deepEqual(resolved, []);
  assert.deepEqual(federationWaits, []);
});

test("a timed-out federation boot explains missing tools after its refusal prefix", async () => {
  const { toolSurface: base } = surface({ refusalPrefix: () => "Mail tools withheld until sign-in." });
  const waits: unknown[] = [];
  const toolSurface: AdminCommandSurface = { ...base, awaitFederation: async required => { waits.push(required); return { settled: false }; } };
  const { result, answers, playbook } = await setup({ body: userTurn, toolSurface });
  assert.deepEqual(answers, []);
  assert.deepEqual(waits, [{ timeoutMs: 5000 }]);
  assert.equal(result?.system, `${SYSTEM_PREAMBLE}\n\n${playbook}\n\nMail tools withheld until sign-in.\n\n${FEDERATION_STILL_CONNECTING_NOTE}`);
  assert.deepEqual(result?.messages, [{ role: "user", content: "Hello there" }]);
});

test("a close during federation leaves no prepared turn even when federation settles", async () => {
  const abort = new AbortController();
  let prefixes = 0;
  const { toolSurface, federationWaits } = surface({ onFederation: () => abort.abort(), refusalPrefix: () => { prefixes++; return "do not read"; } });
  const { result, answers } = await setup({ body: userTurn, toolSurface, abort });
  assert.equal(result, null);
  assert.deepEqual(answers, []);
  assert.deepEqual(federationWaits, [{ timeoutMs: 5000 }]);
  assert.equal(prefixes, 0);
});

test("an omitted body returns the history validation error before credentials or federation", async () => {
  const { toolSurface, federationWaits } = surface({});
  const { result, answers, resolved } = await setup({ body: undefined, toolSurface });
  assert.equal(result, null);
  assert.deepEqual(answers, [{ status: 400, body: { error: { code: "VALIDATION_ERROR", message: "'messages' must end with a non-empty user message" } } }]);
  assert.deepEqual(resolved, []);
  assert.deepEqual(federationWaits, []);
});

test("automatic BYOK preflight degradation leaves the provider available and has its own reference", async t => {
  const deps = createRouteDeps();
  const incidents = createRouteIncidentReporter();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: incidents.errors });
  let providerSystem: string | undefined;
  createAssistantByokModule({ routeDeps: deps, reporter: incidents.reporter }, {
    toolSurface: createAdminCommandSurface(Object.assign(deps, { reporter: incidents.reporter }), { installExtensions: false }),
    createAutomaticRuns: (required, optional) => ({
      ...createAutomaticPluginRuns(required, optional),
      start: async () => { throw new Error("private preflight failure"); },
    }),
    runProvider: async ({ system }) => { providerSystem = system; throw new Error("private provider failure"); },
  }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ ...userTurn, conversationId: "test-chat", byok: { protocol: "anthropic", apiKey: "fake-key", model: "fixture" } }),
  });
  const wire = await response.text();
  assert.match(providerSystem ?? "", /.+/);
  assert.deepEqual(incidents.reports.map(report => report.context.operation), ["assistant.plugin-preflight", "assistant.run"]);
  const [preflightId, providerId] = incidents.reports.map(report => assertRecordedIncidentId({ report }));
  assert.notEqual(preflightId, providerId);
  assert.match(wire, new RegExp(`event: agent\ndata: .*"type":"status".*"errorId":"${preflightId}"`));
  assert.match(wire, new RegExp(`event: error\ndata: .*"errorId":"${providerId}"`));
  assert.doesNotMatch(wire, /private preflight|private provider/);
});
