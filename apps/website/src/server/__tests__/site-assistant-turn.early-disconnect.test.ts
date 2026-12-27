import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import { set as setLegacySetting } from "@jini-ai/core/settings";

import { createRouteDeps } from "../runtime/composition/app.js";
import { createSiteAssistantModule } from "../runtime/composition/modules/site-assistant.js";
import { setPublicAssistantSettings, setSiteAssistantCredential } from "../../assistant/index.js";
import type { RouteDeps } from "../routes/types.js";
import { startTestServer } from "./helpers/http-test-server.js";
import { startStubProviderServer } from "./helpers/stub-provider-server.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/**
 * @file A visitor who leaves before the turn starts listening for the response to close must not
 * cost the owner a provider call. The response emits `close` once, so a late listener never hears it.
 */

const reply = { status: 200, body: `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Hello." }] }, finishReason: "STOP", index: 0 }] })}\n\n` };

/** Blocks the first caller until released; later callers pass straight through. */
function firstCallGate() {
  let reached!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { reached = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const pass = async () => { if (calls++ === 0) { reached(); await held; } };
  return { entered, release, pass };
}

const holdPoints: Record<string, (deps: RouteDeps, pass: () => Promise<void>) => void> = {
  "before the turn handler is entered": (deps, pass) => {
    const limiter = deps.siteAssistantRateLimiter;
    const check = limiter.check.bind(limiter);
    limiter.check = async required => { await pass(); return check(required); };
  },
  "during the turn handler's first await": (deps, pass) => {
    deps.visitorAnalyticsProof = async () => { await pass(); return undefined; };
  },
};

for (const [when, hold] of Object.entries(holdPoints)) test(`a visitor who leaves ${when} makes no provider call`, { timeout: 8_000 }, async t => {
  const deps = createRouteDeps();
  await deps.siteTitleReady;
  await setPublicAssistantSettings({ settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: setLegacySetting,
    clock: deps.clock, ids: deps.idGen, authorize: async () => ({ allowed: true, reason: "test" }), principals: deps.principalRepo },
  { workspaceId: deps.workspaceId, patch: { publicEnabled: true }, callerPrincipalId: "test-caller" });
  let providerCalls = 0;
  const providerUrl = await startStubProviderServer(t, () => { providerCalls++; return reply; });
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
  { workspaceId: deps.workspaceId, apiKey: "test-fake-key-not-real", model: "gemini-flash-latest", baseUrl: providerUrl });
  const gate = firstCallGate();
  t.after(() => gate.release());
  hold(deps, gate.pass);

  let closed!: () => void;
  const serverClosed = new Promise<void>(resolve => { closed = resolve; });
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.once("close", () => closed()); next(); });
  createSiteAssistantModule({ deps, reporter: createRouteIncidentReporter().reporter },
    { env: { ...process.env, GEMINI_API_KEY: "test-fake-key-not-real", TOVU_SITE_ASSISTANT_BASE_URL: providerUrl } }).registerRoutes?.({ app });
  const baseUrl = await startTestServer(app, t);
  const post = (signal?: AbortSignal) => fetch(`${baseUrl}/api/site-assistant/chat`, { method: "POST", ...(signal ? { signal } : {}),
    headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "What posts are on this site?" }) });

  const visitor = new AbortController();
  const abandoned = post(visitor.signal).catch(() => undefined);
  await gate.entered;
  visitor.abort();
  await serverClosed;
  gate.release();
  await abandoned;

  // A second visitor's full turn gives the abandoned one time to reach the provider if it is going to.
  await (await post()).text();
  assert.equal(providerCalls, 1);
});
