import { createRouteIncidentReporter } from "./helpers/route-incident-reporter.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import { CREDENTIAL_MESSAGE_BLOCKED, CREDENTIAL_MESSAGE_POLICY } from "@tovu/contracts/credential-message-policy";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { createAssistantChatsModule } from "../runtime/composition/modules/assistant-chats.js";
import { registerAuthRoutes } from "../inbound/admin-http/dev-auth.js";
import { toWriteServiceDeps } from "../inbound/admin-http/routes/settings/shared.js";
import { set as setSiteSetting } from "../../features/settings/index.js";
import { bootAuthenticated } from "./helpers/http-test-server.js";
import { startStubProviderServer } from "./helpers/stub-provider-server.js";
import type { RouteDeps } from "../routes/types.js";

/**
 * @file The credential check on the admin chat paths that do not start a daemon run: a turn with the
 * person's own provider key, and the saved-message and title writes. Each case uses a site key, the
 * shape only Tovu's own redactor knows, so a path that falls back to the shared one fails here.
 */

const TAIL = "aB0_-".repeat(6);
const SITE_KEY = `tovu_ak_0123456789ab.${TAIL}`;
const REDACTED_KEY = "tovu_ak_0123456789ab.[token removed]";

async function blockCredentialMessages(deps: RouteDeps): Promise<void> {
  await deps.identityReady;
  // The in-memory settings repo is not reentrant, so this write waits for the boot writers.
  await Promise.all([deps.settingsUiTabsReady, deps.assistantSettingsReady, deps.analyticsSettingsReady, deps.siteConsentReady, deps.newsletterReady, deps.commentsReady, deps.pluginRuntimeReady]);
  await setSiteSetting({ deps: toWriteServiceDeps(deps), input: {
    ...CREDENTIAL_MESSAGE_POLICY, scope: "workspace", value: true, workspaceId: deps.workspaceId,
    authWorkspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId,
  } });
}

async function bootChats(t: TestContext, { block = false }: { block?: boolean } = {}) {
  const deps = createRouteDeps();
  const app = express().use(express.json());
  const { errors } = createRouteIncidentReporter();
  registerAuthRoutes({ app, deps, errors });
  createAssistantChatsModule(deps).registerRoutes?.({ errors, app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  if (block) await blockCredentialMessages(deps);
  const call = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${baseUrl}/api/assistant/chats${path}`, { method,
      headers: { cookie, origin: baseUrl, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const create = async (body: unknown = {}) => (await call("", "POST", body)).body.conversation as { id: string; title: string | null };
  return { call, create };
}

async function bootByok(t: TestContext, { block = false }: { block?: boolean } = {}) {
  const deps = createRouteDeps();
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  if (block) await blockCredentialMessages(deps);
  const seen: Array<{ messages: Array<{ content: unknown }> }> = [];
  const providerUrl = await startStubProviderServer(t, (_count, body) => {
    seen.push(body as never);
    const frames = [{ type: "message_start", message: { id: "m", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" }];
    return { status: 200, body: frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("") };
  });
  const send = async (messages: unknown[]) => {
    const response = await fetch(`${baseUrl}/api/admin/v1/assistant/byok-turn`, { method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ messages, byok: { protocol: "anthropic", apiKey: "sk-ant-test-fake-not-real", model: "claude-opus-4-8", baseUrl: providerUrl } }) });
    return { status: response.status, text: await response.text() };
  };
  return { seen, send };
}

test("a saved message and the title derived from it store no site key", async t => {
  const { call, create } = await bootChats(t);
  const { id } = await create();
  const saved = await call(`/${id}/messages/m1`, "PUT", { role: "user", content: `Use ${SITE_KEY} for imports`, createdAt: 1 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.message.content, `Use ${REDACTED_KEY} for imports`);
  const stored = { rows: (await call(`/${id}/messages`)).body, chats: (await call("")).body };
  assert.equal(stored.rows.messages[0].content, `Use ${REDACTED_KEY} for imports`);
  assert.equal(JSON.stringify(stored).includes(TAIL), false);
});

test("a first-message title and a rename store no site key", async t => {
  const { call, create } = await bootChats(t);
  const seeded = await create({ firstMessage: SITE_KEY });
  const renamed = await call(`/${seeded.id}`, "PATCH", { title: SITE_KEY });
  assert.equal(renamed.status, 200);
  assert.equal(JSON.stringify([seeded, renamed.body, (await call("")).body]).includes(TAIL), false);
});

test("with blocking on, a message holding a credential is refused and nothing is stored", async t => {
  const { call, create } = await bootChats(t, { block: true });
  const { id } = await create();
  for (const content of [`Use ${SITE_KEY}`, "Connect api_key=x please"]) {
    assert.deepEqual(await call(`/${id}/messages/m1`, "PUT", { role: "user", content, createdAt: 1 }), { status: 422, body: CREDENTIAL_MESSAGE_BLOCKED });
  }
  assert.deepEqual((await call(`/${id}/messages`)).body.messages, []);
});

test("with blocking on, clean, already-cleaned and assistant messages still save", async t => {
  const { call, create } = await bootChats(t, { block: true });
  const { id } = await create();
  const messages = [
    { id: "a", role: "user", content: "Find my posts", createdAt: 1 },
    { id: "b", role: "user", content: "Connect [token removed]", secretRedaction: { secretRedacted: true, count: 1 }, createdAt: 2 },
    { id: "c", role: "assistant", content: `Your key starts ${SITE_KEY.slice(0, 12)}`, createdAt: 3 },
  ];
  for (const { id: messageId, ...message } of messages) assert.equal((await call(`/${id}/messages/${messageId}`, "PUT", message)).status, 200);
  assert.deepEqual((await call(`/${id}/messages`)).body.messages.map(({ content }: { content: string }) => content), messages.map(({ content }) => content));
});

test("an own-key turn sends no site key to the provider", async t => {
  const { seen, send } = await bootByok(t);
  const { status } = await send([{ role: "user", content: `Save ${SITE_KEY}` }, { role: "assistant", content: "Which one?" }, { role: "user", content: `This: ${SITE_KEY}` }]);
  assert.equal(status, 200);
  assert.equal(seen.length, 1);
  assert.equal(JSON.stringify(seen).includes(TAIL), false);
  assert.equal(seen[0]!.messages[0]!.content, `Save ${REDACTED_KEY}`);
});

test("with blocking on, an own-key turn is refused for the newest message only", async t => {
  const { seen, send } = await bootByok(t, { block: true });
  for (const message of [{ content: `Use ${SITE_KEY}` }, { content: "Connect api_key=x please" }, { content: "Connect [token removed]", secretRedacted: true }]) {
    const refused = await send([{ role: "user", ...message }]);
    assert.equal(refused.status, 422);
    assert.deepEqual(JSON.parse(refused.text), CREDENTIAL_MESSAGE_BLOCKED);
  }
  assert.equal(seen.length, 0, "a refused turn never reaches the provider");
  const older = await send([{ role: "user", content: `Use ${SITE_KEY}` }, { role: "assistant", content: "No." }, { role: "user", content: "Find my posts" }]);
  assert.equal(older.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(JSON.stringify(seen).includes(TAIL), false);
});
