import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { resolveSiteRoot } from "#src/platform/site-dir/index";
import { CREDENTIAL_PASTE_MODEL_NOTE } from "../../assistant/credential-guidance.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTracker } from "@jini-ai/observability/node";
import { ALL_CHAT_DELETE_TOOLS } from "../../assistant/permanent-delete-tool-gate.js";
import { ASSISTANT_PERMANENT_DELETES_NAMESPACE, ASSISTANT_PERMANENT_DELETES_KEY } from "../../contracts/headless/index.js";
import { set as setSiteSetting } from "../../features/settings/index.js";
import { toWriteServiceDeps } from "../inbound/admin-http/routes/settings/shared.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readTestTrace } from "./helpers/sqlite-trace.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveAgentPluginLayout } from "../../features/agent-plugins/layout.js";
import { createTovuAgentPluginLifecycle, installAgentPlugin, recordBundledAgentPluginDigests, resolveAgentPluginRefs } from "../../features/agent-plugins/lifecycle.js";
import { selectedPluginSourceRoot } from "../../features/agent-plugins/__tests__/fixtures/bundled-source-root.js";
import { PLAYBOOK_POINTER, readPlaybook } from "../../assistant/playbook.js";
import { forceRemove } from "../../features/agent-plugins/__tests__/fixtures/force-remove.js";

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import express from "express";
import { createContributionRegistry, createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { createAssistantByokModule } from "../runtime/composition/modules/assistant-byok.js";
import { FEDERATION_STILL_CONNECTING_NOTE, SYSTEM_PREAMBLE } from "../runtime/composition/modules/assistant-byok-preflight.js";
import { DETAILED_REPLY_GUIDANCE } from "../inbound/assistant/assistant-runtime-guidance.js";
import { registerAuthRoutes } from "../inbound/admin-http/dev-auth.js";
import type { DerivedToolContributor, ToolContributor } from "@jini-ai/core";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { MCP_UI_TOOL_CALLS_PATH, createAdminCommandSurface, type AdminCommandSurface } from "../../assistant/index.js";
import { installFirstPartyToolContributors } from "../runtime/composition/tool-catalog-manifest.js";
import { formatCustomInstructionsOverlay } from "@jini-ai/agent-runtime/custom-instructions";
import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import { INSTRUCTIONS_NAMESPACE } from "../../features/settings/index.js";
import { bootAuthenticated, startTestServer } from "./helpers/http-test-server.js";
import { startStubProviderServer, type StubProviderReply, type StubProviderRequest } from "./helpers/stub-provider-server.js";
import type { RouteDeps } from "../routes/types.js";
import { assertSpanOmits, createInMemoryOtel } from "../../platform/observability/__tests__/fixtures/in-memory-otel.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";


/**
 * @file Route-level coverage for `POST /api/admin/v1/assistant/byok-turn` (`modules/assistant-byok.ts`)
 * — the admin dock's "API · BYOK" execution mode, 2026-08-04.
 *
 * The property under test that matters most: a BYOK-mode turn can call a REAL admin tool
 * (`content_read.workspace`, from the identical `buildAssistantToolRegistrations` catalog the daemon uses)
 * and get a REAL result back — not a stub, not a mocked tool executor. Only the outbound call to
 * Anthropic is mocked (mirrors `site-assistant-routes.test.ts`'s identical posture for Google: no
 * live external dependency in a scoped test run, but everything on Tovu's own side of that boundary
 * is exercised for real).
 *
 * Auth uses an explicit permission grant (`workspace.manage`, the permission `content_read.workspace` inherits from `workspace_get`'s own catalog entry —
 * `@jini-ai/cms/workspace`'s `agent-tools.ts`) rather than the seeded dev owner, so this test does
 * not silently depend on exactly which permissions that seed happens to carry.
 */

const WORKSPACE_ID = "workspace-local";
const BYOK_TURN_PATH = "/api/admin/v1/assistant/byok-turn";

let grantCounter = 0;
/** Seed real grants independently of HTTP login so direct surface calls use the same identity. */
async function principalWithPermissions({ deps, permissions }: { deps: RouteDeps; permissions: readonly string[] }, _options = {}): Promise<{ id: string; username: string }> {
  await deps.identityReady;
  const suffix = `${++grantCounter}`;
  const principalId = `grant-principal-byok-${suffix}`;
  const policyId = `grant-policy-byok-${suffix}`;
  const username = `grant-byok-${suffix}`;

  await deps.principalRepo.save({
    id: principalId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: `Grants: ${permissions.join(", ") || "(none)"}`,
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId,
    workspaceId: deps.workspaceId,
    username,
    passwordHash: await deps.passwordHasher.hash({ password: "grant-pw" }),
  });
  await deps.policyRepo.save({ version: 1, id: policyId, workspaceId: deps.workspaceId, name: `grant-policy-${suffix}`, isBuiltin: false, isFrozen: false });
  for (const permission of permissions) {
    await deps.policyPermissionRepo.save({
      id: `grant-pp-${suffix}-${permission}`,
      workspaceId: deps.workspaceId,
      policyId,
      permission,
      resourceType: null,
      constraintJson: null,
    });
  }
  await deps.principalPolicyRepo.save({ id: `grant-link-${suffix}`, workspaceId: deps.workspaceId, principalId, policyId });
  return { id: principalId, username };
}

/** Mirrors `admin-assistant-execution-routes.test.ts`'s identical helper. */
async function loginWithPermissions(deps: RouteDeps, baseUrl: string, permissions: readonly string[]): Promise<string> {
  const { username } = await principalWithPermissions({ deps, permissions });
  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: "grant-pw" }),
  });
  assert.equal(login.status, 200);
  return login.headers.get("set-cookie")?.split(";")[0] ?? "";
}

/** Writes `core.instructions.custom` straight at `deps.settingsRepo` — the same shape
 *  `custom-instructions.test.ts`'s own `writeCustomInstructions` helper uses, standing in for what an
 *  admin's Settings -> Instructions tab save does. Awaits `settingsUiTabsReady` first so the
 *  definition is guaranteed registered (see that field's own doc on `RouteDeps`). */
async function writeCustomInstructions(deps: RouteDeps, text: string): Promise<void> {
  await deps.settingsUiTabsReady;
  const definition = (await deps.settingsRepo.listActiveDefinitions({ workspaceId: null })).find(
    (d) => d.namespace === INSTRUCTIONS_NAMESPACE && d.key === "custom",
  );
  assert.ok(definition, "core.instructions.custom must be registered before writing a value");
  await deps.settingsRepo.saveWorkspaceValue({
    settingId: definition.settingId,
    scope: "workspace",
    workspaceId: deps.workspaceId,
    principalId: null,
    valueJson: text,
    state: "set",
    defVersion: definition.version,
    seq: 1,
    updatedBy: "test",
    updatedAt: deps.clock.nowIso(),
    originPluginId: null,
  });
}

/**
 * Real `content/event:`/`data:` SSE framing, matching `@jini-ai/agent-runtime`'s own
 * `providers/__tests__/anthropic-messages.test.ts` helpers exactly (same wire shape
 * `runAnthropicToolTurn` actually parses) — copied rather than imported, mirroring
 * `site-assistant-routes.test.ts`'s identical choice for its own Google helpers, for the same
 * reason: a drift in either side's understanding of the shape should fail these tests, not pass
 * vacuously against a shape nothing real produces.
 */
function sseFrame(type: string, data: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}
function messageStart(id = "msg_1"): string {
  return sseFrame("message_start", {
    type: "message_start",
    message: { id, type: "message", role: "assistant", content: [], model: "claude-opus-4-8", stop_reason: null, stop_sequence: null },
  });
}
function textBlock(index: number, text: string): string {
  return (
    sseFrame("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }) +
    sseFrame("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text } }) +
    sseFrame("content_block_stop", { type: "content_block_stop", index })
  );
}
function toolUseBlock(index: number, id: string, name: string, input: unknown): string {
  return (
    sseFrame("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } }) +
    sseFrame("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }) +
    sseFrame("content_block_stop", { type: "content_block_stop", index })
  );
}
function messageDelta(stopReason: string): string {
  return sseFrame("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 10 } });
}
function messageStop(): string {
  return sseFrame("message_stop", { type: "message_stop" });
}
function sseBody(...lines: string[]): StubProviderReply {
  return { status: 200, body: lines.join("") };
}

/** Boots a real loopback stub standing in for the provider host and returns its URL for the caller
 *  to embed in the request body's `byok.baseUrl` field — the substitution point that still works
 *  now that `@jini-ai/agent-runtime`'s adapters dial `pinnedFetch` (`node:https`/`node:http`
 *  directly), not `globalThis.fetch` (see `stub-provider-server.ts`'s own doc for the full history:
 *  stubbing the global stopped intercepting anything once the provider adapters moved to a DNS-
 *  pinned transport for the SSRF/DNS-rebinding fix). Replaces the old `stubAnthropicFetch`/
 *  `stubHostFetch` host-substring-matching pair — with an explicit `baseUrl` override there is no
 *  longer a real host to match against. Thin re-export of `startStubProviderServer` under this
 *  file's own established name. */
async function stubProvider(
  t: import("node:test").TestContext,
  respond: (callCount: number, requestBody: Record<string, unknown>, request: StubProviderRequest) => StubProviderReply,
): Promise<string> {
  return startStubProviderServer(t, respond);
}

function postByokTurn(baseUrl: string, cookie: string, body: unknown): Promise<Response> {
  return fetch(`${baseUrl}${BYOK_TURN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

/** Splits a completed SSE response body into `{event, payload}` frames — the test-side counterpart
 *  to `assistant-transport.ts`'s `readSseFrames`, over the whole (already-finished) response text
 *  rather than a live stream, since the test just needs to assert on the full frame sequence. */
function parseSseFrames(text: string): Array<{ event: string; payload: Record<string, unknown> }> {
  return text
    .split("\n\n")
    .filter((raw) => raw.trim().length > 0)
    .map((raw) => {
      let event = "message";
      const dataLines: string[] = [];
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      return { event, payload: JSON.parse(dataLines.join("\n")) as Record<string, unknown> };
    });
}

/**
 * Splits one already-decoded chunk of SSE text on frame boundaries, returning the trailing
 * incomplete fragment (if any) so the caller can prepend it to the next chunk. Shared by
 * {@link readSseFramesLive} — the read-while-open counterpart to {@link parseSseFrames} above, needed
 * for a redemption test that must act (POST a confirmation) WHILE the BYOK turn's own SSE response is
 * still open, which `res.text()` cannot express since it waits for the connection to close.
 */
function splitSseFrames(buffer: string): { frames: Array<{ event: string; payload: Record<string, unknown> }>; rest: string } {
  const frames: Array<{ event: string; payload: Record<string, unknown> }> = [];
  let rest = buffer;
  let boundary: number;
  while ((boundary = rest.indexOf("\n\n")) !== -1) {
    const raw = rest.slice(0, boundary);
    rest = rest.slice(boundary + 2);
    if (raw.trim().length === 0) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of raw.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    frames.push({ event, payload: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
  }
  return { frames, rest };
}

/**
 * Reads frames off a LIVE (not-yet-finished) SSE response body, stopping as soon as `stopWhen`
 * matches one — so a test can act on that frame (e.g. redeem a parked confirmation) before the
 * server-side handler that is waiting on that action ever resolves. Returns the still-open `reader`
 * so the caller can keep draining the rest of the stream afterward with a second call.
 *
 * @complexity O(n) in bytes read before `stopWhen` first matches (or the stream ends).
 */
async function readSseFramesLive(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  stopWhen: (frame: { event: string; payload: Record<string, unknown> }) => boolean,
): Promise<{ frames: Array<{ event: string; payload: Record<string, unknown> }>; done: boolean }> {
  const decoder = new TextDecoder();
  let buffer = "";
  const seen: Array<{ event: string; payload: Record<string, unknown> }> = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    const { frames, rest } = splitSseFrames(buffer);
    buffer = rest;
    for (const frame of frames) {
      seen.push(frame);
      if (stopWhen(frame)) return { frames: seen, done: false };
    }
    if (done) return { frames: seen, done: true };
  }
}

/** Pulls the `SURFACE_EXCHANGE_ID_PARAM` value back out of an `mcp-ui` frame's rendered resource —
 *  it is interpolated into the confirmation dialog's inline script (`buildConfirmationSurface`'s own
 *  doc: "the only place it may go"), not exposed as a separate structured field, so a real caller
 *  (the rendered dialog itself) and this test recover it the same way: by reading the resource's own
 *  rendered text.
 *
 *  Walks the ALREADY-`JSON.parse`d payload's string leaves directly, rather than
 *  `JSON.stringify`-ing the whole payload and regexing that: the resource's HTML `text` field is
 *  itself a JSON-escaped string (one level of `\"` escaping survives from the original wire frame,
 *  by design — that HTML embeds `PLAN`'s own `JSON.stringify`d params object). Re-`JSON.stringify`ing
 *  the parsed object re-escapes those already-unescaped quotes a SECOND time (`\"` becomes `\\\"`),
 *  so a plain-quote regex against the re-stringified text never matches the double-escaped one —
 *  caught by a standalone repro before this was ever run inside `node --test`, where the resulting
 *  `assert.ok` failure would otherwise have raced against this file's still-parked exchange in
 *  `t.after`'s `server.close()` and looked like a hang, not a clean assertion failure. */
function extractExchangeId(mcpUiPayload: Record<string, unknown>): string {
  const pattern = /"__exchangeId":"([^"]+)"/;
  function search(value: unknown): string | null {
    if (typeof value === "string") return pattern.exec(value)?.[1] ?? null;
    if (Array.isArray(value)) {
      for (const entry of value) {
        const found = search(entry);
        if (found) return found;
      }
      return null;
    }
    if (value !== null && typeof value === "object") {
      for (const entry of Object.values(value)) {
        const found = search(entry);
        if (found) return found;
      }
      return null;
    }
    return null;
  }
  const found = search(mcpUiPayload);
  assert.ok(found, `expected an interpolated ${SURFACE_EXCHANGE_ID_PARAM} somewhere in the mcp-ui resource, found none`);
  return found!;
}

/** Route deps whose site has the shipped how-tovu-works seeded in a temp folder. Plain
 * `createRouteDeps()` reads the developer's own site folder, so the playbook there was whatever that
 * site last installed (an old version locally, none in CI). */
async function playbookRouteDeps(t: import("node:test").TestContext): Promise<ReturnType<typeof createRouteDeps>> {
  const siteDir = await mkdtemp(path.join(tmpdir(), "byok-site-playbook-"));
  t.after(() => forceRemove(siteDir));
  const source = await selectedPluginSourceRoot({ pluginIds: ["how-tovu-works"] });
  t.after(() => source.dispose());
  const deps = createRouteDeps();
  deps.agentPluginLayout = resolveAgentPluginLayout({ siteDir }, { env: {} });
  const seeded = await createTovuAgentPluginLifecycle({ layout: deps.agentPluginLayout })
    .seedBundledAgentPlugins({ layout: deps.agentPluginLayout, workspaceId: deps.workspaceId, sourceRoot: source.root });
  assert.equal(seeded.outcomes.find(item => item.pluginId === "how-tovu-works")?.status, "seeded");
  return deps;
}

/**
 * @jini-ai/agent-runtime appends one "Current date: <weekday>, <yyyy-mm-dd> (time zone: <zone>)." line
 * to every provider turn's system text, so the model knows today. Everything before it stays exact.
 */
function assertSystemWithDateLine(actual: unknown, expectedPrefix: string): void {
  assert.equal(typeof actual, "string");
  const text = actual as string;
  const cut = text.lastIndexOf("\nCurrent date: ");
  assert.ok(cut > 0, "the system text ends with the current date line");
  assert.equal(text.slice(0, cut), expectedPrefix);
  assert.match(text.slice(cut + 1), /^Current date: [A-Z][a-z]+day, \d{4}-\d{2}-\d{2} \(time zone: [^()\n]+\)\.$/);
}

/** The playbook the site resolves for these deps. It must be the real body: comparing the pointer
 * with itself would pass even when the playbook never resolves. */
async function sitePlaybook(deps: ReturnType<typeof createRouteDeps>): Promise<string> {
  const playbook = await readPlaybook({ workspaceLayout: deps.agentPluginLayout.forWorkspace({ workspaceId: deps.workspaceId }), resolve: resolveAgentPluginRefs });
  assert.notEqual(playbook, PLAYBOOK_POINTER);
  assert.match(playbook, /## Routing/);
  return playbook;
}

const BYOK_BODY = {
  messages: [{ role: "user", content: "What is this workspace called? Use your tool." }],
  byok: { protocol: "anthropic", apiKey: "sk-ant-test-fake-not-real", model: "claude-opus-4-8" },
};

for (const missing of [false, true]) {
  test(`${BYOK_TURN_PATH} honours explicit plugin picks${missing ? ' and skips failed picks with one notice' : ' without a relevance match'}`, async t => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'byok-pinned-plugins-'));
    t.after(() => forceRemove(cwd));
    const layout = resolveAgentPluginLayout({ siteDir: resolveSiteRoot({ env: {}, cwd: cwd }) }, { env: {} });
    const deps = createRouteDeps();
    deps.agentPluginLayout = layout;
    const skill = '# Synthetic guidance\n\nUse the unique pinned-plugin fixture instructions.';
    const archive = new Uint8Array(Buffer.from('byok-pinned-fixture'));
    // Real installation and resolution exercise activation/trust; only the archive reader is fake.
    await installAgentPlugin({
      archive, expectedSha256: createHash('sha256').update(archive).digest('hex'),
      layout, workspaceId: deps.workspaceId,
      archiveReader: { async *entries() {
        for (const [entryPath, content] of [
          ['plugin.json', JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'synthetic', version: '1.0.0' })],
          ['skills/synthetic/SKILL.md', skill],
        ]) {
          const bytes = Buffer.from(content!, 'utf8');
          yield { kind: 'file' as const, entryPath: entryPath!, declaredSize: bytes.length, executable: false,
            async *openReadStream() { yield bytes; } };
        }
      } },
    });
    const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
    let calls = 0;
    const providerUrl = await stubProvider(t, (_count, body) => {
      calls++;
      assert.ok(JSON.stringify(body.system).includes(skill.replace(/\n/g, '\\n')), 'explicit guidance reaches the provider on an unrelated request');
      return sseBody(messageStart(), textBlock(0, 'The run continued.'), messageDelta('end_turn'), messageStop());
    });
    const res = await postByokTurn(baseUrl, cookie, {
      ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl },
      pluginRefIds: missing ? ['missing-one', 'synthetic', 'missing-two'] : ['synthetic'],
    });
    const frames = parseSseFrames(await res.text());
    assert.equal(calls, 1);
    assert.equal(frames.some(frame => frame.event === 'error'), false);
    assert.equal(frames.filter(frame => frame.payload.type === 'status' && String(frame.payload.label).includes('were skipped')).length, missing ? 1 : 0);
    assert.ok(frames.some(frame => frame.event === 'agent' && frame.payload.delta === 'The run continued.'));
    assert.ok(frames.some(frame => frame.event === 'end'));
  });
}

test(`${BYOK_TURN_PATH} puts the how-tovu-works playbook in 'system' once, even when the person also pins it`, async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'byok-playbook-'));
  t.after(() => forceRemove(cwd));
  const layout = resolveAgentPluginLayout({ siteDir: resolveSiteRoot({ env: {}, cwd: cwd }) }, { env: {} });
  const deps = createRouteDeps();
  deps.agentPluginLayout = layout;
  const skill = '# How Tovu works\n\nUNIQUE_PLAYBOOK_FIXTURE_BODY';
  const archive = new Uint8Array(Buffer.from('byok-playbook-fixture'));
  await installAgentPlugin({
    archive, expectedSha256: createHash('sha256').update(archive).digest('hex'),
    layout, workspaceId: deps.workspaceId,
    archiveReader: { async *entries() {
      for (const [entryPath, content] of [
        ['plugin.json', JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'how-tovu-works', version: '1.0.0' })],
        ['skills/how-tovu-works/SKILL.md', skill],
      ]) {
        const bytes = Buffer.from(content!, 'utf8');
        yield { kind: 'file' as const, entryPath: entryPath!, declaredSize: bytes.length, executable: false,
          async *openReadStream() { yield bytes; } };
      }
    } },
  });
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const systems: string[] = [];
  const providerUrl = await stubProvider(t, (_count, body) => {
    systems.push(String(body.system));
    return sseBody(messageStart(), textBlock(0, 'Done.'), messageDelta('end_turn'), messageStop());
  });
  for (const pluginRefIds of [[], ['how-tovu-works']]) {
    const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl }, pluginRefIds });
    assert.equal(res.status, 200);
    await res.text();
  }
  assert.equal(systems.length, 2);
  for (const system of systems) {
    assert.ok(system.startsWith(`${SYSTEM_PREAMBLE}\n\n`), 'the playbook follows the fixed preamble');
    assert.equal(system.split('UNIQUE_PLAYBOOK_FIXTURE_BODY').length - 1, 1, system.slice(-400));
  }
});

test(`${BYOK_TURN_PATH} adds the detailed-reply sentence only for a person who chose Detailed`, async t => {
  const deps = await playbookRouteDeps(t);
  const { baseUrl } = await bootAuthenticated(createApp(deps), t);
  // The in-memory settings repo is not reentrant, so wait for every boot chain that writes settings.
  await Promise.all([deps.identityReady, deps.siteTitleReady, deps.settingsUiTabsReady, deps.assistantSettingsReady,
    deps.analyticsSettingsReady, deps.siteConsentReady, deps.newsletterReady, deps.commentsReady, deps.pluginRuntimeReady]);
  const { id: principalId, username } = await principalWithPermissions({ deps, permissions: ["workspace.manage"] });
  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: "grant-pw" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const systems: string[] = [];
  const providerUrl = await stubProvider(t, (_count, body) => {
    systems.push(String(body.system));
    return sseBody(messageStart(), textBlock(0, "Done."), messageDelta("end_turn"), messageStop());
  });
  const turn = async () => {
    const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
    assert.equal(res.status, 200);
    await res.text();
  };
  await turn();
  await setSiteSetting({ deps: toWriteServiceDeps(deps), input: {
    namespace: "core.interface", key: "replyLength", scope: "user", value: "detailed", principalId,
    workspaceId: deps.workspaceId, authWorkspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId,
  } });
  await turn();
  const playbook = await sitePlaybook(deps);
  assertSystemWithDateLine(systems[0], `${SYSTEM_PREAMBLE}\n\n${playbook}`);
  assertSystemWithDateLine(systems[1], `${SYSTEM_PREAMBLE}\n\n${playbook}\n\n${DETAILED_REPLY_GUIDANCE}`);
});

test(`${BYOK_TURN_PATH} requires a session — an unauthenticated caller never reaches it`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const baseUrl = await startTestServer(app, t);

  const res = await postByokTurn(baseUrl, "", BYOK_BODY);
  assert.equal(res.status, 401);
});

test(`${BYOK_TURN_PATH} rejects a request with no usable BYOK credential before touching the provider`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  // No provider stub needed: credential validation fails before `runProviderToolTurn` is ever
  // reached, so there is nothing to intercept — see `stub-provider-server.ts`'s doc for why a
  // `globalThis.fetch` mock would not have intercepted a real outbound call here anyway.
  const res = await postByokTurn(baseUrl, cookie, { messages: BYOK_BODY.messages, byok: { protocol: "anthropic" } });
  assert.equal(res.status, 400);
});

test("SQLite trace records a model turn and the real admin tool call in one BYOK run", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-byok-trace-"));
  const file = path.join(dir, "nested", "assistant.sqlite");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.TOVU_AI_TRACE_PATH;
  process.env.TOVU_AI_TRACE_PATH = file;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_AI_TRACE_PATH;
    else process.env.TOVU_AI_TRACE_PATH = previous;
  });
  const deps = createRouteDeps();
  const { baseUrl } = await bootAuthenticated(createApp(deps), t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);
  const providerUrl = await stubProvider(t, call => call === 1
    ? sseBody(messageStart(), toolUseBlock(0, "trace-tool", "execute_delegated_tool", { toolId: "content_read.workspace", input: {} }), messageDelta("tool_use"), messageStop())
    : sseBody(messageStart("msg_2"), textBlock(0, "Done."), messageDelta("end_turn"), messageStop()));
  const response = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(response.status, 200);
  const frames = parseSseFrames(await response.text());
  assert.equal(frames.find(frame => frame.payload.type === "tool_result")?.payload.isError, false);
  await deps.flushTelemetry?.();
  const { run, events } = await readTestTrace({ path: file });
  assert.equal(run.length, 1);
  assert.equal(run[0]?.outcome, "succeeded");
  assert.ok(events.some(event => event.kind === "turn" && event.model === BYOK_BODY.byok.model));
  assert.ok(events.some(event => event.kind === "tool_call" && event.name === "execute_delegated_tool" && event.is_error === 0));
});

test(`${BYOK_TURN_PATH} runs a REAL admin tool through a BYOK provider turn and streams a real result back`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  const expectedWorkspace = await deps.workspaceRepo.findById({ id: deps.workspaceId });
  assert.ok(expectedWorkspace);
  let continuation: Record<string, unknown> | undefined;
  const requests: StubProviderRequest[] = [];
  const providerUrl = await stubProvider(t, (callCount, requestBody, request) => {
    requests.push(request);
    if (callCount === 2) continuation = requestBody;
    if (callCount === 1) {
      // First turn: the model reaches `content_read.workspace` (the collapsed `workspace_get`) the only way a BYOK turn now offers — through
      // Jini's fixed provider tool list, which is what the
      // route publishes instead of all 131 real descriptors. The real tool id is an ARGUMENT now,
      // not the tool name.
      return sseBody(messageStart(), toolUseBlock(0, "toolu_1", "execute_delegated_tool", { toolId: "content_read.workspace", input: {} }), messageDelta("tool_use"), messageStop());
    }
    // Second turn (after the REAL tool result is appended to the conversation): the model replies
    // in plain text. The assertion below on the SECOND call's request body is what proves the tool
    // actually ran — a stubbed/skipped executor would leave no real result to echo back here.
    return sseBody(messageStart("msg_2"), textBlock(0, "This workspace is named Tovu Dev."), messageDelta("end_turn"), messageStop());
  });

  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("content-type")?.startsWith("text/event-stream"));

  const frames = parseSseFrames(await res.text());

  const toolUseFrame = frames.find((f) => f.event === "agent" && f.payload.type === "tool_use");
  assert.ok(toolUseFrame, "expected a tool_use event on the wire");
  assert.equal(toolUseFrame!.payload.name, "execute_delegated_tool");
  assert.equal((toolUseFrame!.payload.input as { toolId?: string }).toolId, "content_read.workspace");

  const toolResultFrame = frames.find((f) => f.event === "agent" && f.payload.type === "tool_result");
  assert.ok(toolResultFrame, "expected a tool_result event on the wire");
  assert.equal(toolResultFrame!.payload.isError, false);
  // The REAL `workspace_get` handler's output, reached under its collapsed `content_read.workspace` id — proves this round-tripped through
  // `toolExecutor.execute` against the real workspace repo, not a stub. `deps.workspaceId` is this
  // test's own seeded workspace id, which only the real handler could have echoed back.
  // With no id, the collapsed card chooses workspace_list and returns the exact list envelope.
  const resultContent = String(toolResultFrame!.payload.content);
  assert.match(resultContent, new RegExp(deps.workspaceId));
  assert.deepEqual(JSON.parse(resultContent), { workspaces: [expectedWorkspace] });

  const textFrame = frames.find((f) => f.event === "agent" && f.payload.type === "text_delta");
  assert.ok(textFrame, "expected a text_delta event with the model's final reply");
  assert.equal(textFrame!.payload.delta, "This workspace is named Tovu Dev.");

  const endFrame = frames.find((f) => f.event === "end");
  assert.ok(endFrame, "expected a terminal end frame");
  assert.equal(requests.length, 2);
  assert.ok(continuation, "the provider must receive the real tool result");
  const resultBlocks = (continuation!.messages as Array<{ content: unknown }>).at(-1)!.content;
  assert.deepEqual(resultBlocks, [{ type: "tool_result", tool_use_id: "toolu_1", content: resultContent }]);
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/messages");
    assert.equal(request.headers["x-api-key"], BYOK_BODY.byok.apiKey);
    assert.equal(request.headers["anthropic-version"], "2023-06-01");
  }
});

test(`${BYOK_TURN_PATH} refuses a workspace mutation by a content.read-only session`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["content.read"]);
  const before = await deps.workspaceRepo.findById({ id: deps.workspaceId });
  assert.ok(before);
  const providerUrl = await stubProvider(t, (callCount) => callCount === 1
    ? sseBody(messageStart(), toolUseBlock(0, "denied-call", "execute_delegated_tool", {
      // expectedVersion is required input; without it the call stops at validation, not at permission.
      toolId: "workspace_update", input: { expectedVersion: 1, name: "Unauthorized rename" },
    }), messageDelta("tool_use"), messageStop())
    : sseBody(messageStart("msg_2"), textBlock(0, "Refused."), messageDelta("end_turn"), messageStop()));

  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  const frames = parseSseFrames(await res.text());
  const result = frames.find((f) => f.event === "agent" && f.payload.type === "tool_result");
  assert.ok(result);
  assert.equal(result.payload.toolUseId, "denied-call");
  assert.equal(result.payload.isError, true);
  assert.match(String(result.payload.content), /not authorized|forbidden|permission|denied/i);
  assert.deepEqual(await deps.workspaceRepo.findById({ id: deps.workspaceId }), before);
});

test(`${BYOK_TURN_PATH} reports a provider error on its own SSE event name, not folded into 'agent'`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  const providerUrl = await stubProvider(t, () => ({ status: 401, body: JSON.stringify({ error: { message: "invalid x-api-key" } }) }));

  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200); // headers already flushed before the provider call fails
  const frames = parseSseFrames(await res.text());
  const errorFrame = frames.find((f) => f.event === "error");
  assert.ok(errorFrame, "expected an 'error' SSE event, not a swallowed/miscategorized one");
});

/**
 * Regression coverage for the admin Instructions tab (`core.instructions.custom`) applying to BYOK
 * turns — before `resolveByokSystemPrompt` (`assistant-byok.ts`), this route always sent the bare
 * {@link SYSTEM_PREAMBLE}, so an operator's saved instructions silently had no effect in BYOK mode even
 * though the identical Local CLI path (`agent-daemon-server.ts`'s `systemOverlay()`) already applied
 * them. Asserts the exact composed string the provider receives, built from the SAME
 * `formatCustomInstructionsOverlay` production code uses to format the overlay, so this test does not
 * duplicate that header text as a second hardcoded literal that could drift from the real one.
 */
test(`${BYOK_TURN_PATH} composes 'system' from SYSTEM_PREAMBLE, the playbook and the admin Instructions tab's custom overlay, when one is set`, async (t) => {
  const deps = await playbookRouteDeps(t);
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  await writeCustomInstructions(deps, "Always respond in pirate slang.");

  let capturedSystem: unknown;
  const providerUrl = await stubProvider(t, (_callCount, requestBody) => {
    capturedSystem = requestBody.system;
    return sseBody(messageStart(), textBlock(0, "Arrr, ahoy."), messageDelta("end_turn"), messageStop());
  });

  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  await res.text(); // drain the stream so the request completes

  const expectedOverlay = formatCustomInstructionsOverlay({ customInstructions: "Always respond in pirate slang." });
  assertSystemWithDateLine(capturedSystem, `${SYSTEM_PREAMBLE}\n\n${await sitePlaybook(deps)}\n\n${expectedOverlay}`);
});

// Demo V3 2026-10-05 / owner 2026-10-05: the per-message screen block (which page is open, where
// drawings appear) reached only the Local CLI path; a BYOK turn never saw the screen at all.
test(`${BYOK_TURN_PATH} puts the admin screen block in front of the newest user message`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  let capturedMessages: Array<{ role: string; content: unknown }> = [];
  const providerUrl = await stubProvider(t, (_callCount, requestBody) => {
    capturedMessages = requestBody.messages as Array<{ role: string; content: unknown }>;
    return sseBody(messageStart(), textBlock(0, "Hello."), messageDelta("end_turn"), messageStop());
  });

  const res = await postByokTurn(baseUrl, cookie, {
    ...BYOK_BODY,
    pageContext: { path: "/playground", section: "playground", drawingSurface: "canvas" },
    byok: { ...BYOK_BODY.byok, baseUrl: providerUrl },
  });
  assert.equal(res.status, 200);
  await res.text();

  const firstUser = JSON.stringify(capturedMessages.find((message) => message.role === "user")?.content);
  assert.match(firstUser, /\[Current admin screen/);
  assert.match(firstUser, /- Where drawings appear: on this screen's canvas, not in the chat/);
  assert.match(firstUser, /What is this workspace called\? Use your tool\./);
});

test(`${BYOK_TURN_PATH} sends SYSTEM_PREAMBLE plus the playbook as 'system' when no custom instructions are set`, async (t) => {
  const deps = await playbookRouteDeps(t);
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  let capturedSystem: unknown;
  const providerUrl = await stubProvider(t, (_callCount, requestBody) => {
    capturedSystem = requestBody.system;
    return sseBody(messageStart(), textBlock(0, "Hello."), messageDelta("end_turn"), messageStop());
  });

  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  await res.text();

  assertSystemWithDateLine(capturedSystem, `${SYSTEM_PREAMBLE}\n\n${await sitePlaybook(deps)}`);
});

/**
 * Bare `AdminCommandSurface` stand-in for the federation system-prompt tests below — deliberately NOT
 * built through `createAdminCommandSurface` (which would spin up a real registry/executor/federation
 * runtime these tests have no interest in controlling). The turn gets an empty per-run exposure
 * through the same required factory production uses. Everything else is a placeholder for a turn with no
 * tool_use block, and the whole object is cast past the full interface rather than hand-filling
 * the remaining executor ports with fakes nothing here exercises.
 */
function stubAdminCommandSurface(options: { readonly settled: boolean; readonly refusalPrefix?: string }): AdminCommandSurface {
  return {
    registry: createToolRegistry({}),
    providerTools: [],
    surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }),
    executeTool: async () => ({ content: "" }),
    ready: Promise.resolve(),
    awaitFederation: async () => ({ settled: options.settled }),
    // The module also composes its server-owned daemon-call adapters, even when this fixture
    // exercises only a BYOK turn. Keep their required port real and empty, without booting I/O.
    daemonCalls: { executor: createToolExecutor({ registry: createToolRegistry({}) }), listToolsFor: async () => [] },
    readFederationAdmissions: async () => ({ connections: [], configFailures: [] }),
    ...(options.refusalPrefix !== undefined ? { federation: { refusalPrefix: () => options.refusalPrefix } } : {}),
  } as unknown as AdminCommandSurface;
}

/** Builds only the BYOK route around a caller-supplied surface for focused prompt/abort tests.
 * Tests that answer cards use the full app so its authenticated delivery endpoint is mounted. */
async function bootWithStubSurface(
  deps: ReturnType<typeof createRouteDeps>, toolSurface: AdminCommandSurface, t: import("node:test").TestContext,
  { reporter = testToolReporter(), runProvider }: {
    reporter?: Parameters<typeof createAssistantByokModule>[0]["reporter"];
    runProvider?: NonNullable<Parameters<typeof createAssistantByokModule>[1]>["runProvider"];
  } = {},
) {
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter, routeDeps: deps }, { toolSurface, ...(runProvider ? { runProvider } : {}) }).registerRoutes?.({ app });
  return bootAuthenticated(app, t);
}

/**
 * RED-first coverage for §2.1 item 6 / S5 of `design-byok-external-mcp-2026-09-24.md`: a turn whose
 * `awaitFederation` call times out gets `FEDERATION_STILL_CONNECTING_NOTE` appended, and a turn whose
 * surface reports federation drift gets that `refusalPrefix()` text too — both ahead of the custom
 * overlay, in the fixed order `resolveByokSystemPrompt`'s own doc specifies.
 */
test(`${BYOK_TURN_PATH} composes 'system' with the federation refusal prefix and the still-connecting note when awaitFederation does not settle`, async (t) => {
  const deps = await playbookRouteDeps(t);
  await deps.identityReady;
  const toolSurface = stubAdminCommandSurface({ settled: false, refusalPrefix: "PREFIX" });
  const { baseUrl } = await bootWithStubSurface(deps, toolSurface, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  let capturedSystem: unknown;
  const providerUrl = await stubProvider(t, (_callCount, requestBody) => {
    capturedSystem = requestBody.system;
    return sseBody(messageStart(), textBlock(0, "Hello."), messageDelta("end_turn"), messageStop());
  });

  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  await res.text();

  assertSystemWithDateLine(capturedSystem, `${SYSTEM_PREAMBLE}\n\n${await sitePlaybook(deps)}\n\nPREFIX\n\n${FEDERATION_STILL_CONNECTING_NOTE}`);
});

test(`${BYOK_TURN_PATH} sends SYSTEM_PREAMBLE plus the playbook when the surface has no federation drift and awaitFederation settles`, async (t) => {
  const deps = await playbookRouteDeps(t);
  await deps.identityReady;
  const toolSurface = stubAdminCommandSurface({ settled: true });
  const { baseUrl } = await bootWithStubSurface(deps, toolSurface, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  let capturedSystem: unknown;
  const providerUrl = await stubProvider(t, (_callCount, requestBody) => {
    capturedSystem = requestBody.system;
    return sseBody(messageStart(), textBlock(0, "Hello."), messageDelta("end_turn"), messageStop());
  });

  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  await res.text();

  assertSystemWithDateLine(capturedSystem, `${SYSTEM_PREAMBLE}\n\n${await sitePlaybook(deps)}`);
});

/**
 * Coverage for the other 3 protocols (`@jini-ai/agent-runtime/providers/tool-turn`'s `runOpenAiTurn`/`runAzureTurn`/
 * `runGoogleTurn`) — previously "implemented but unverified" per the 2026-08-04 milestone report.
 * OpenAI's own wire helpers below are copied from `@jini-ai/agent-runtime`'s
 * `providers/__tests__/openai-chat.test.ts` (same reasoning as the Anthropic helpers above: a drift
 * in either side's understanding of the shape should fail these tests, not pass vacuously). Azure
 * reuses the identical chunk shape — its chat/completions wire format is OpenAI-compatible, only the
 * request URL differs (`{baseUrl}/openai/deployments/{model}/chat/completions`, confirmed against
 * `azure-chat.ts`'s own `azureRequestUrl`).
 */
function chunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}
function openAiDone(): string {
  return "data: [DONE]\n\n";
}
function openAiTextChunk(content: string): string {
  return chunk({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content }, finish_reason: null }] });
}
function openAiToolCallStartChunk(index: number, id: string, name: string): string {
  return chunk({ id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index, id, type: "function", function: { name, arguments: "" } }] }, finish_reason: null }] });
}
function openAiToolCallArgsChunk(index: number, argsFragment: string): string {
  return chunk({ id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: argsFragment } }] }, finish_reason: null }] });
}
function openAiFinishChunk(reason: string): string {
  return chunk({ id: "c1", choices: [{ index: 0, delta: {}, finish_reason: reason }] });
}

test(`${BYOK_TURN_PATH} (openai protocol): a FAILED tool call folds isError into the content string, not a discarded field`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  const requests: StubProviderRequest[] = [];
  let secondRequestBody: Record<string, unknown> | undefined;
  const providerUrl = await stubProvider(t, (callCount, requestBody, request) => {
    requests.push(request);
    if (callCount === 1) {
      // `workspace_update` with an EMPTY input — `updateWorkspace` itself throws
      // `WorkspaceValidationError` on an empty update (its own catalog entry's documented
      // contract: "At least one of name/slug is required"). A deterministic, real handler
      // failure — `ToolExecutor` catches it and reports `status: 'failed'`, exercising the exact
      // "OpenAiToolResult has no isError field" gap the milestone report flagged as unverified.
      // Routed through the meta-tool set (what the route publishes now), with `input: {}` as the
      // EMPTY update — so the failure under test is still `updateWorkspace`'s own thrown
      // `WorkspaceValidationError` surfacing as `ToolExecutor`'s `status: 'failed'`. Naming
      // `workspace_update` as the tool NAME here would also produce an `isError` result, but a
      // different one (`executeTool`'s "not a callable tool here"), and this test would then
      // pass without ever reaching a real handler.
      return sseBody(
        openAiToolCallStartChunk(0, "call_1", "execute_delegated_tool"),
        openAiToolCallArgsChunk(0, '{"toolId":"workspace_update","input":{}}'),
        openAiFinishChunk("tool_calls"),
        openAiDone(),
      );
    }
    secondRequestBody = requestBody;
    return sseBody(openAiTextChunk("I could not update that."), openAiFinishChunk("stop"), openAiDone());
  });

  const res = await postByokTurn(baseUrl, cookie, { messages: BYOK_BODY.messages, byok: { protocol: "openai", apiKey: "sk-test-fake", model: "gpt-4o", baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  const frames = parseSseFrames(await res.text());

  const toolResultFrame = frames.find((f) => f.event === "agent" && f.payload.type === "tool_result");
  assert.ok(toolResultFrame, "expected a tool_result event");
  // This is a real discovery, not an assumption going in: `runOpenAiToolTurn`'s OWN `tool_result`
  // event always reports `isError: false` for any plain-string content — verified by reading
  // `openai-chat.ts`'s internal result guard, which only ever sets `isError: true` for the
  // adapter's OWN content-shape violations (e.g. an oversized image), never for what a host's
  // `executeTool` returned. So the wire's `isError` is NOT trustworthy taken from the adapter
  // directly — `@jini-ai/agent-runtime/providers/tool-turn`'s `runOpenAiTurn` derives it instead from whether `content`
  // carries the `[tool error]` fold marker. Both are asserted below: this is the property that
  // would break if that derivation were ever removed and the raw (always-false) adapter value crept
  // back in — a UI coloring a "failed" tool result off `isError` would stop distinguishing a failed
  // openai/azure tool call from a successful one, with only the text still saying so.
  assert.equal(toolResultFrame!.payload.isError, true);
  assert.match(String(toolResultFrame!.payload.content), /\[tool error\]/);

  // The actual wire assertion: OpenAI's `role:'tool'` message has no `isError` field at all, so the
  // ONLY way the model can learn this call failed is if the failure text is folded into `content`
  // itself. If `runOpenAiTurn`'s executeTool wrapper regressed to returning `{content, isError}`
  // unfolded, this second request would carry a bare success-looking tool message with the model
  // never told anything went wrong — this assertion is what would have caught that class of bug.
  assert.ok(secondRequestBody, "expected a second request once the tool result was appended");
  assert.match(JSON.stringify(secondRequestBody), /\[tool error\]/);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    assert.equal(request.headers.authorization, "Bearer sk-test-fake");
  }
});

test(`${BYOK_TURN_PATH} (azure protocol): a real tool round-trips through the OpenAI-compatible chat/completions wire shape`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  const expectedWorkspace = await deps.workspaceRepo.findById({ id: deps.workspaceId });
  assert.ok(expectedWorkspace);
  let continuation: Record<string, unknown> | undefined;
  const requests: StubProviderRequest[] = [];
  const providerUrl = await stubProvider(t, (callCount, requestBody, request) => {
    requests.push(request);
    if (callCount === 2) continuation = requestBody;
    if (callCount === 1) {
      // Through the meta-tool set — see the Anthropic round-trip test's own note. Sent as two
      // argument fragments, which also keeps this test's coverage of the adapter's incremental
      // `arguments` reassembly now that there are real arguments to reassemble.
      return sseBody(
        openAiToolCallStartChunk(0, "call_1", "execute_delegated_tool"),
        openAiToolCallArgsChunk(0, '{"toolId":"content_read.'),
        openAiToolCallArgsChunk(0, 'workspace","input":{}}'),
        openAiFinishChunk("tool_calls"),
        openAiDone(),
      );
    }
    return sseBody(openAiTextChunk("This workspace is named Tovu Dev."), openAiFinishChunk("stop"), openAiDone());
  });

  const res = await postByokTurn(baseUrl, cookie, {
    messages: BYOK_BODY.messages,
    byok: { protocol: "azure", apiKey: "azure-test-fake", model: "gpt-4o-deployment", baseUrl: providerUrl },
  });
  assert.equal(res.status, 200);
  const frames = parseSseFrames(await res.text());

  const toolResultFrame = frames.find((f) => f.event === "agent" && f.payload.type === "tool_result");
  assert.ok(toolResultFrame, "expected a tool_result event");
  assert.equal(toolResultFrame!.payload.isError, false);
  assert.match(String(toolResultFrame!.payload.content), new RegExp(deps.workspaceId));
  const resultContent = String(toolResultFrame!.payload.content);
  assert.deepEqual(JSON.parse(resultContent), { workspaces: [expectedWorkspace] });

  const endFrame = frames.find((f) => f.event === "end");
  assert.ok(endFrame, "expected a terminal end frame");
  assert.equal(requests.length, 2);
  assert.ok(continuation, "the provider must receive the real tool result");
  const messages = continuation!.messages as Array<Record<string, unknown>>;
  assert.deepEqual(messages.find((m) => m.role === "tool"), { role: "tool", tool_call_id: "call_1", content: resultContent });
  assert.equal(continuation!.model, undefined, "Azure selects the deployment in the URL");
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/openai/deployments/gpt-4o-deployment/chat/completions?api-version=2024-10-21");
    assert.equal(request.headers["api-key"], "azure-test-fake");
    assert.equal(request.headers.authorization, undefined);
  }
});

test(`${BYOK_TURN_PATH} (azure protocol): rejects with a clear error when no baseUrl is supplied, before any request`, async (t) => {
  const deps = createRouteDeps();
  const incidents = createRouteIncidentReporter();
  let dispatches = 0;
  const { baseUrl } = await bootWithStubSurface(deps, stubAdminCommandSurface({ settled: true }), t, {
    reporter: incidents.reporter,
    runProvider: async () => { dispatches++; throw new Error("Azure provider dispatched without its base URL"); },
  });
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);
  const res = await postByokTurn(baseUrl, cookie, {
    messages: BYOK_BODY.messages,
    byok: { protocol: "azure", apiKey: "azure-test-fake", model: "gpt-4o-deployment" },
  });
  assert.equal(res.status, 200);
  const frames = parseSseFrames(await res.text());
  assert.deepEqual(frames.filter(({ event }) => event === "error" || event === "end"), [
    { event: "error", payload: { type: "error", message: "Set the Azure base URL before sending your message again." } },
    { event: "end", payload: { reason: "error" } },
  ]);
  assert.equal(dispatches, 0);
  assert.equal(incidents.reports.length, 0);
  assert.equal(incidents.entries.length, 0);
});

test(`${BYOK_TURN_PATH} (google protocol): a real tool round-trips through Gemini's streamGenerateContent wire shape`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);

  // Mirrors `site-assistant-routes.test.ts`'s identical Gemini wire helpers exactly — same shape
  // `runGoogleToolTurn` actually parses.
  function functionCallCandidate(name: string, args: unknown, id: string): string {
    return chunk({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name, args, id } }] }, index: 0 }] });
  }
  function textCandidate(text: string, finishReason: string): string {
    return chunk({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason, index: 0 }] });
  }

  const expectedWorkspace = await deps.workspaceRepo.findById({ id: deps.workspaceId });
  assert.ok(expectedWorkspace);
  let continuation: Record<string, unknown> | undefined;
  const requests: StubProviderRequest[] = [];
  const providerUrl = await stubProvider(t, (callCount, requestBody, request) => {
    requests.push(request);
    if (callCount === 2) continuation = requestBody;
    if (callCount === 1) {
      return sseBody(functionCallCandidate("execute_delegated_tool", { toolId: "content_read.workspace", input: {} }, "call_1"), textCandidate("", "STOP"));
    }
    return sseBody(textCandidate("This workspace is named Tovu Dev.", "STOP"));
  });

  const res = await postByokTurn(baseUrl, cookie, {
    messages: BYOK_BODY.messages,
    byok: { protocol: "google", apiKey: "google-test-fake", model: "gemini-flash-latest", baseUrl: providerUrl },
  });
  assert.equal(res.status, 200);
  const frames = parseSseFrames(await res.text());

  const toolResultFrame = frames.find((f) => f.event === "agent" && f.payload.type === "tool_result");
  assert.ok(toolResultFrame, "expected a tool_result event");
  assert.equal(toolResultFrame!.payload.isError, false);
  assert.match(String(toolResultFrame!.payload.content), new RegExp(deps.workspaceId));
  const resultContent = String(toolResultFrame!.payload.content);
  assert.deepEqual(JSON.parse(resultContent), { workspaces: [expectedWorkspace] });

  const endFrame = frames.find((f) => f.event === "end");
  assert.ok(endFrame, "expected a terminal end frame");
  assert.equal(requests.length, 2);
  assert.ok(continuation, "the provider must receive the real tool result");
  const contents = continuation!.contents as Array<{ parts: unknown[] }>;
  assert.deepEqual(contents.at(-1)!.parts, [{ functionResponse: {
    name: "execute_delegated_tool", id: "call_1", response: { content: resultContent, isError: false },
  } }]);
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1beta/models/gemini-flash-latest:streamGenerateContent?alt=sse");
    assert.equal(request.headers["x-goog-api-key"], "google-test-fake");
  }
});

/** The gated tool this section parks: permanent deletion still waits for a human Confirm click. */
const PURGE_TOOL_ID = "trash_purge_item";

/** Seeds one draft post, moves it to the Trash, and stubs the Anthropic turn that asks
 *  `trash_purge_item` to permanently delete its Trash row — the shared setup for every test below in
 *  this section. Turn 2's stub is generic ("Done.") because each test's own assertions are about the
 *  tool_result/redemption plumbing, not the model's final wording. Returns the stub server's URL,
 *  which the caller must thread into the request body's `byok.baseUrl` field. */
async function seedTrashedPostAndStubPurgeTurn(t: import("node:test").TestContext, deps: RouteDeps, postId: string): Promise<string> {
  await deps.postRepo.save({
    id: postId,
    workspaceId: deps.workspaceId,
    title: "BYOK emitSurface probe",
    slug: postId,
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "draft",
    kind: "post",
    updatedAt: deps.clock.nowIso(),
    version: 1,
  });
  const marker = await deps.trash.trash({
    workspaceId: deps.workspaceId,
    entityType: POST_ENTITY_TYPE,
    entityId: postId,
    actor: { principalId: "seed" },
    display: { title: "BYOK emitSurface probe" },
    at: deps.clock.nowIso(),
    expectedVersion: 1,
  });
  assert.equal(marker.ok, true, "seeding the post into the Trash");
  const trashItemId = await trashRowFor(deps, postId);
  assert.ok(trashItemId, "the trashed post must have a Trash row");

  return stubProvider(t, (callCount) => {
    if (callCount === 1) {
      return sseBody(
        messageStart(),
        toolUseBlock(0, "toolu_1", "execute_delegated_tool", { toolId: PURGE_TOOL_ID, input: { trashItemId } }),
        messageDelta("tool_use"),
        messageStop(),
      );
    }
    return sseBody(messageStart("msg_2"), textBlock(0, "Done."), messageDelta("end_turn"), messageStop());
  });
}

/** The first-party contributed domains (`trash_purge_item` among them) a hand-built surface needs —
 *  `createApp`'s own BYOK module installs these; a test composing `createAdminCommandSurface` directly
 *  must pass them itself. */
function firstPartyContributions() {
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  return contributions;
}

/** The Trash row id holding `postId`, or undefined once it has been purged. */
async function trashRowFor(deps: RouteDeps, postId: string): Promise<string | undefined> {
  const page = await deps.trash.list({ workspaceId: deps.workspaceId, now: deps.clock.nowIso(), limit: 50 });
  return page.items.find((item) => item.entityType === POST_ENTITY_TYPE && item.entityId === postId)?.id;
}

/**
 * `trash_purge_item` stands in for `content_post_delete`, which raised a confirmation card here until
 * 6eac86229 ("confirm destructive and protected actions only") made reversible removal immediate.
 * Permanent deletion still waits for a human Confirm click, so it is the gated tool this section
 * drives. Before the redemption slice, BYOK mode omitted `emitSurface` entirely and a gated tool
 * failed closed with a thrown error rather than parking (see git history for that prior test).
 * `assistant-byok.ts` now builds a real `SurfaceEmitter` per tool call, so this same tool call PARKS
 * instead — and `modules/assistant.ts`'s redemption proxy can deliver into it directly, against the
 * SAME `surfaceExchanges` store `app.ts` composed both modules with. This test proves the whole chain
 * is reachable end-to-end, through the real routes, with a real effect (the post is actually purged) —
 * not just that a surface event appears on the wire.
 */
test(`${BYOK_TURN_PATH}: trash_purge_item PARKS via a real emitSurface, and redeeming the confirmation through the LOCAL (non-daemon) delivery path actually purges the post`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["content.read", "content.write"]);

  const otherCookie = await loginWithPermissions(deps, baseUrl, ["content.read", "content.write"]);

  const postId = `byok-park-redeem-confirm-${Date.now()}`;
  await grantChatDeletes(deps);
  const providerUrl = await seedTrashedPostAndStubPurgeTurn(t, deps, postId);

  const res = await postByokTurn(baseUrl, cookie, { messages: [{ role: "user", content: "Delete that draft post." }], byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  assert.ok(res.body, "expected a readable stream body");
  const reader = res.body!.getReader();

  // `reader.cancel()` in `finally`, not left to `bootAuthenticated`'s own `t.after(() => server.close())`:
  // if any assertion below throws WHILE the exchange is still parked (e.g. before redemption), the
  // server-side handler stays blocked in `askOnce` and `server.close()` would then wait out the full
  // production TTL before its callback fires — turning a fast assertion failure into a slow one. See
  // this file's own commit history for the standalone repro that caught exactly this shape of bug in
  // `extractExchangeId`. Cancelling here unconditionally closes the connection, which the server's own
  // `res.on("close", ...)` guard (`assistant-byok.ts`) already turns into a clean abort.
  try {
    // Read only until the confirmation dialog appears — the server-side handler is now parked on
    // `askOnce`, awaiting exactly the redemption POST below, and will not produce a `tool_result` or
    // `end` frame until it arrives. Reading the whole body first (`res.text()`) would hang forever.
    const { frames: framesBeforeRedemption, done: endedBeforeSurface } = await readSseFramesLive(
      reader,
      (frame) => frame.event === "agent" && frame.payload.type === "mcp-ui",
    );
    assert.ok(!endedBeforeSurface, "the stream ended before raising a confirmation dialog — the tool did not park");
    const surfaceFrame = framesBeforeRedemption.find((f) => f.event === "agent" && f.payload.type === "mcp-ui")!;
    assert.equal(surfaceFrame.payload.toolUseId, "toolu_1", "the surface must correlate to the tool_use that raised it");
    const exchangeId = extractExchangeId(surfaceFrame.payload);

    const foreignRedeem = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
      method: "POST",
      headers: { cookie: otherCookie, "content-type": "application/json" },
      body: JSON.stringify({ toolName: PURGE_TOOL_ID, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: "confirm" } }),
    });
    assert.equal(foreignRedeem.status, 409);
    assert.equal((await foreignRedeem.json()).reason, "binding-mismatch");
    assert.ok(await trashRowFor(deps, postId), "a foreign redemption must not purge the post");

    // The redemption call: a separate HTTP request, exactly the shape `McpUiSurfaceCard`'s
    // "Permanently delete" button issues, hitting the SAME endpoint the daemon-mode path uses.
    const redeem = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ toolName: PURGE_TOOL_ID, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: "confirm" } }),
    });
    assert.equal(redeem.status, 202, "expected the LOCAL store to deliver — a 4xx/5xx here means it fell through to (or was rejected by) the daemon instead");
    assert.deepEqual(await redeem.json(), { delivered: true });

    // Now drain the rest of the original stream — the parked call has been answered and the turn can
    // finish.
    const { frames: remainingFrames } = await readSseFramesLive(reader, () => false);
    const frames = [...framesBeforeRedemption, ...remainingFrames];

    const toolResultFrame = frames.find((f) => f.event === "agent" && f.payload.type === "tool_result");
    assert.ok(toolResultFrame, "expected a tool_result event — the parked call resolved, it did not hang");
    assert.notEqual(toolResultFrame!.payload.isError, true);
    const parsedResult = JSON.parse(String(toolResultFrame!.payload.content)) as { removed: boolean; purged: number };
    assert.equal(parsedResult.removed, true);
    assert.equal(parsedResult.purged, 1);

    const endFrame = frames.find((f) => f.event === "end");
    assert.ok(endFrame, "expected a terminal end frame — the turn completed normally");
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  assert.equal(await trashRowFor(deps, postId), undefined, "the Trash row must be gone");
  assert.equal(
    await deps.postRepo.findById({ workspaceId: deps.workspaceId, id: postId }),
    null,
    "the post must actually be purged — this is a real effect, not a stubbed one",
  );
});

test(`${BYOK_TURN_PATH}: disconnecting a parked purge aborts the tool, closes its exchange, and prevents deletion`, { timeout: 15_000 }, async (t) => {
  const deps = createRouteDeps();
  await deps.identityReady;
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 5_000, maxLifetimeMs: 5_000 });
  await grantChatDeletes(deps);
  const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { surfaceExchangeStore: store, contributions: firstPartyContributions() });
  let toolSignal: AbortSignal | undefined;
  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolve) => { resolveFinished = resolve; });
  const observedSurface: AdminCommandSurface = {
    ...surface,
    async executeTool(required, options) {
      toolSignal = options?.signal;
      try {
        return await surface.executeTool(required, options);
      } finally {
        resolveFinished();
      }
    },
  };
  const { baseUrl } = await bootWithStubSurface(deps, observedSurface, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["content.read", "content.write"]);
  const postId = "byok-disconnected-delete";
  await grantChatDeletes(deps);
  const providerUrl = await seedTrashedPostAndStubPurgeTurn(t, deps, postId);
  const res = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  const reader = res.body!.getReader();
  try {
    const { frames } = await readSseFramesLive(reader, (f) => f.event === "agent" && f.payload.type === "mcp-ui");
    assert.ok(frames.some((f) => f.payload.type === "mcp-ui"));
    assert.equal(store.size(), 1);
    assert.ok(toolSignal);
    assert.equal(toolSignal.aborted, false);
    await reader.cancel();
    await finished;
    assert.equal(toolSignal.aborted, true, "the HTTP close must abort the active tool");
    assert.equal(store.size(), 0, "the abandoned exchange must be cleaned up");
    assert.ok(await trashRowFor(deps, postId), "an abandoned purge must leave the post in the Trash");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
});

test(`${BYOK_TURN_PATH}: cancelling the same confirmation dialog leaves the post untouched`, async (t) => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["content.read", "content.write"]);

  const postId = `byok-park-redeem-cancel-${Date.now()}`;
  await grantChatDeletes(deps);
  const providerUrl = await seedTrashedPostAndStubPurgeTurn(t, deps, postId);

  const res = await postByokTurn(baseUrl, cookie, { messages: [{ role: "user", content: "Delete that draft post." }], byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  const reader = res.body!.getReader();

  // See the sibling "confirm" test above for why cleanup is explicit here rather than left to
  // `bootAuthenticated`'s own `t.after(() => server.close())`.
  try {
    const { frames: framesBeforeRedemption } = await readSseFramesLive(reader, (frame) => frame.event === "agent" && frame.payload.type === "mcp-ui");
    const surfaceFrame = framesBeforeRedemption.find((f) => f.event === "agent" && f.payload.type === "mcp-ui")!;
    const exchangeId = extractExchangeId(surfaceFrame.payload);

    const redeem = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ toolName: PURGE_TOOL_ID, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: "cancel" } }),
    });
    assert.equal(redeem.status, 202);

    const { frames: remainingFrames } = await readSseFramesLive(reader, () => false);
    const frames = [...framesBeforeRedemption, ...remainingFrames];
    const toolResultFrame = frames.find((f) => f.event === "agent" && f.payload.type === "tool_result");
    assert.ok(toolResultFrame);
    const parsedResult = JSON.parse(String(toolResultFrame!.payload.content)) as { removed: boolean; cancelled: boolean };
    assert.equal(parsedResult.removed, false);
    assert.equal(parsedResult.cancelled, true);
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  assert.ok(await trashRowFor(deps, postId), "cancelling must not delete anything");
});

/**
 * Run-bound cards follow the executing call, so the owner can still answer after the store's
 * unleased deadlines. Prove both contracts with the same short-TTL store, then cancel through the
 * real HTTP surface endpoint and retain the bounded-completion and no-deletion checks.
 */
test(`${BYOK_TURN_PATH}: a run-bound confirmation survives short store TTLs and a human cancel promptly ends the turn without deleting`, async (t) => {
  const deps = createRouteDeps();
  await deps.identityReady;

  const scheduler = createTimeoutScheduler({});
  const schedule = t.mock.method(scheduler, "schedule");
  const shortTtlStore = createSurfaceExchangeStore({ scheduler, clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 30, maxLifetimeMs: 60 });
  await grantChatDeletes(deps);
  const toolSurface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { surfaceExchangeStore: shortTtlStore, contributions: firstPartyContributions() });
  const { baseUrl } = await bootAuthenticated(createApp(deps, { assistantToolSurface: toolSurface }), t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["content.read", "content.write"]);

  const unleased = shortTtlStore.open({ binding: { toolId: "ttl-positive-control", principalId: "owner" }, emit: async () => {} });
  assert.deepEqual(await unleased.receive({}), { status: "expired" }, "the configured short TTL still expires unleased exchanges");
  assert.equal(shortTtlStore.size(), 0);
  assert.equal(schedule.mock.callCount(), 2, "the unleased control arms idle and lifetime timers");

  const postId = `byok-no-hang-probe-${Date.now()}`;
  const providerUrl = await seedTrashedPostAndStubPurgeTurn(t, deps, postId);
  const res = await postByokTurn(baseUrl, cookie, { messages: [{ role: "user", content: "Delete that draft post." }], byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(res.status, 200);
  assert.ok(res.body);
  const reader = res.body.getReader();
  try {
    const { frames: beforeAnswer, done } = await readSseFramesLive(reader, frame => frame.event === "agent" && frame.payload.type === "mcp-ui");
    assert.equal(done, false, "the confirmation must park the real tool call");
    const surfaceFrame = beforeAnswer.find(frame => frame.event === "agent" && frame.payload.type === "mcp-ui");
    assert.ok(surfaceFrame, "the actual confirmation dialog must reach the browser");
    assert.equal(surfaceFrame.payload.toolUseId, "toolu_1");
    const exchangeId = extractExchangeId(surfaceFrame.payload);

    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(shortTtlStore.size(), 1, "the run-bound card survives both configured store deadlines");
    assert.equal(schedule.mock.callCount(), 2, "the run-bound card must not arm independent expiry timers");
    assert.ok(await trashRowFor(deps, postId), "waiting for an answer must not delete the post");

    const startedAt = Date.now();
    const cancel = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ toolName: PURGE_TOOL_ID, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: "cancel" } }),
    });
    assert.equal(cancel.status, 202);
    assert.deepEqual(await cancel.json(), { delivered: true });
    const { frames: afterAnswer } = await readSseFramesLive(reader, () => false);
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 5_000, `expected the human cancel to end the park in well under 5s, took ${elapsedMs}ms`);

    const result = afterAnswer.find(frame => frame.event === "agent" && frame.payload.type === "tool_result");
    assert.ok(result, "the parked call must resolve to a truthful result");
    assert.notEqual(result.payload.isError, true);
    assert.deepEqual(JSON.parse(String(result.payload.content)), { removed: false, cancelled: true, note: "The user cancelled. Nothing was changed.",
      approvalCard: { decision: "declined", buttons: ["Permanently delete", "Cancel"], pressed: "Cancel", note: "This approval card is closed. Do not ask the person to press a button on it." } });
    assert.ok(afterAnswer.some(frame => frame.event === "end"), "the turn must complete normally");
    assert.equal(shortTtlStore.size(), 0, "the answered exchange is released");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  assert.ok(await trashRowFor(deps, postId), "nothing was deleted — the human cancelled");
  assert.ok(await deps.postRepo.findById({ workspaceId: deps.workspaceId, id: postId }), "the real post remains stored");
});

// --- Spans: one root agent-run span per BYOK turn, named for the protocol, ended with how the turn
// ended — never exporting the API key or the conversation.

/** Boots the BYOK route with an in-memory OTel port injected as `RouteDeps.observability`. */
async function bootTraced(t: import("node:test").TestContext) {
  const { exporter, port } = createInMemoryOtel();
  const deps = createRouteDeps();
  deps.observability = port;
  deps.tracker = createTracker({ observability: port });
  const { baseUrl } = await bootAuthenticated(createApp(deps), t);
  const cookie = await loginWithPermissions(deps, baseUrl, ["workspace.manage"]);
  const agentRunSpan = async () => {
    const find = () => exporter.getFinishedSpans().find((span) => span.name.startsWith("invoke_agent"));
    for (let waited = 0; !find() && waited < 2_000; waited += 10) await new Promise((r) => setTimeout(r, 10));
    const span = find();
    assert.ok(span, "expected one agent-run span");
    return span;
  };
  return { baseUrl, cookie, agentRunSpan };
}

test(`${BYOK_TURN_PATH} spans: a completed turn is one root invoke_agent span named for the protocol, succeeded`, async (t) => {
  const { baseUrl, cookie, agentRunSpan } = await bootTraced(t);
  const providerUrl = await stubProvider(t, () => sseBody(messageStart(), textBlock(0, "Hi."), messageDelta("end_turn"), messageStop()));

  await (await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } })).text();

  const run = await agentRunSpan();
  assert.equal(run.name, "invoke_agent anthropic");
  assert.equal(run.kind, SpanKind.INTERNAL);
  assert.equal(run.parentSpanContext, undefined, "a turn is its own trace root");
  assert.equal(run.attributes["agent.run.status"], "succeeded");
  assert.equal(typeof run.attributes["agent.run.id"], "string");
  assert.equal(run.status.code, SpanStatusCode.UNSET);
  assertSpanOmits(run, [BYOK_BODY.byok.apiKey, "What is this workspace called"]);
});

test(`${BYOK_TURN_PATH} spans: a provider failure ends the turn's span as failed with an ERROR status`, async (t) => {
  const { baseUrl, cookie, agentRunSpan } = await bootTraced(t);
  const providerUrl = await stubProvider(t, () => ({ status: 401, body: JSON.stringify({ error: { message: "invalid x-api-key" } }) }));

  await (await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } })).text();

  const run = await agentRunSpan();
  assert.equal(run.attributes["agent.run.status"], "failed");
  assert.equal(run.status.code, SpanStatusCode.ERROR);
  assertSpanOmits(run, [BYOK_BODY.byok.apiKey, "invalid x-api-key"]);
});

test(`${BYOK_TURN_PATH} spans: the browser disconnecting mid-turn ends the span as canceled, not failed`, async (t) => {
  const { baseUrl, cookie, agentRunSpan } = await bootTraced(t);
  let arrived!: () => void;
  const providerCalled = new Promise<void>((resolve) => { arrived = resolve; });
  const silentProvider = createServer(() => arrived()); // never answers: the turn is mid-flight
  await new Promise<void>((resolve) => silentProvider.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    silentProvider.closeAllConnections();
    return new Promise<void>((resolve) => silentProvider.close(() => resolve()));
  });
  const controller = new AbortController();

  const pending = fetch(`${baseUrl}${BYOK_TURN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ ...BYOK_BODY, byok: { ...BYOK_BODY.byok, baseUrl: `http://127.0.0.1:${(silentProvider.address() as AddressInfo).port}` } }),
    signal: controller.signal,
  }).then((res) => res.text());
  await providerCalled;
  controller.abort();
  await assert.rejects(pending, { constructor: DOMException, name: "AbortError", message: "This operation was aborted" });

  const run = await agentRunSpan();
  assert.equal(run.attributes["agent.run.status"], "canceled");
  assert.equal(run.status.code, SpanStatusCode.UNSET);
});

test('BYOK removes credential text from every user history message before provider input', async t => {
  const deps = createRouteDeps();
  const { baseUrl } = await bootAuthenticated(createApp(deps), t);
  const cookie = await loginWithPermissions(deps, baseUrl, ['workspace.manage']);
  const seen: unknown[] = [];
  const providerUrl = await stubProvider(t, (_count, body) => {
    seen.push(body);
    return sseBody(messageStart(), textBlock(0, 'Use the secure card.'), messageDelta('end_turn'), messageStop());
  });
  const secret = 'sk-' + 'A1b2C3d4E5f6G7h8I9j0';
  const response = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY,
    messages: [{ role: 'user', content: `Save ${secret}` }, { role: 'assistant', content: 'Which account?' }, { role: 'user', content: `Connect with ${secret}` }],
    byok: { ...BYOK_BODY.byok, baseUrl: providerUrl },
  });
  assert.equal(response.status, 200); await response.text();
  assert.equal(seen.length, 1);
  assert.equal(JSON.stringify(seen).includes(secret), false, 'raw credential reached the provider');
  const messages = (seen[0] as { messages: Array<{ role: string; content: unknown }> }).messages;
  assert.equal(JSON.stringify(messages[0]!.content).includes('Save [token removed]'), true);
  assert.equal(JSON.stringify(messages[2]!.content).includes('Connect with [token removed]'), true);
  const note = CREDENTIAL_PASTE_MODEL_NOTE;
  assert.equal(messages[0]!.content, 'Save [token removed]');
  assert.equal(messages[2]!.content, `Connect with [token removed]\n\n${note}`);
});

test('BYOK uses the client redaction signal and leaves placeholder prose and assistant text unchanged', async t => {
  const deps = createRouteDeps();
  const { baseUrl } = await bootAuthenticated(createApp(deps), t);
  const cookie = await loginWithPermissions(deps, baseUrl, ['workspace.manage']);
  const seen: unknown[] = [];
  const providerUrl = await stubProvider(t, (_count, body) => {
    seen.push(body);
    return sseBody(messageStart(), textBlock(0, 'Use the secure card.'), messageDelta('end_turn'), messageStop());
  });
  const response = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY,
    messages: [{ role: 'user', content: 'Explain [token removed]' }, { role: 'assistant', content: 'Which account?', secretRedacted: true }, { role: 'user', content: 'Connect with [token removed]', secretRedacted: true }],
    byok: { ...BYOK_BODY.byok, baseUrl: providerUrl },
  });
  assert.equal(response.status, 200); await response.text();
  assert.equal(seen.length, 1);
  const messages = (seen[0] as { messages: Array<{ content: unknown }> }).messages;
  assert.deepEqual(messages.map(message => message.content), [
    'Explain [token removed]',
    'Which account?',
    `Connect with [token removed]\n\n${CREDENTIAL_PASTE_MODEL_NOTE}`,
  ]);
});

async function grantChatDeletes(deps: ReturnType<typeof createRouteDeps>) {
  await deps.identityReady; await deps.settingsUiTabsReady;
  // Boot keeps writing settings after settingsUiTabsReady (the other boot chains); the in-memory
  // repo is not reentrant, so this test write waits for every boot chain that writes settings.
  await Promise.all([deps.assistantSettingsReady, deps.analyticsSettingsReady, deps.siteConsentReady, deps.newsletterReady, deps.commentsReady, deps.pluginRuntimeReady]);
  await setSiteSetting({ deps: toWriteServiceDeps(deps), input: {
    namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE, key: ASSISTANT_PERMANENT_DELETES_KEY,
    scope: "workspace", value: ALL_CHAT_DELETE_TOOLS, workspaceId: deps.workspaceId,
    authWorkspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId,
  } });
}
test("BYOK discovery is OFF by default and updates checked tools without rebuilding the surface", async () => {
  const deps = createRouteDeps(); await deps.identityReady; await deps.settingsUiTabsReady;
  const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { contributions: firstPartyContributions(), installExtensions: false });
  // d1c1fbd9a grants owners all deletes; the site switch still governs authorized non-owners.
  const principal = await principalWithPermissions({ deps, permissions: ["content.read"] }), run = { id: "pdel-discovery" };
  const describe = () => surface.executeTool({ principal: principal, run: run, call: { name: "describe_tool", input: { id: "trash_empty" } } });
  const off = await describe(); assert.equal(off.isError, true);
  await grantChatDeletes(deps);
  assert.equal((await describe()).isError, undefined);
  await setSiteSetting({ deps: toWriteServiceDeps(deps), input: { namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE,
    key: ASSISTANT_PERMANENT_DELETES_KEY, scope: "workspace", value: { enabled: true, allowedToolIds: ["trash_empty"] },
    workspaceId: deps.workspaceId, authWorkspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId } });
  assert.equal((await surface.executeTool({ principal: principal, run: run, call: { name: "describe_tool", input: { id: "trash_purge_item" } } })).isError, true);
  assert.equal((await describe()).isError, undefined);
});


test("BYOK execute-time revocation refuses a previously discovered handler without opening a card", async () => {
  const deps = createRouteDeps(); await grantChatDeletes(deps);
  const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { contributions: firstPartyContributions(), installExtensions: false });
  const principal = await principalWithPermissions({ deps, permissions: ["content.read"] }), run = { id: "pdel-revoke" };
  assert.equal((await surface.executeTool({ principal: principal, run: run, call: { name: "describe_tool", input: { id: "trash_empty" } } })).isError, undefined);
  await setSiteSetting({ deps: toWriteServiceDeps(deps), input: { namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE,
    key: ASSISTANT_PERMANENT_DELETES_KEY, scope: "workspace", value: { enabled: false, allowedToolIds: ["trash_empty"] },
    workspaceId: deps.workspaceId, authWorkspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId } });
  const result = await surface.executeTool({ principal: principal, run: run, call: { name: "execute_delegated_tool", input: { toolId: "trash_empty", input: {} } } }, { signal: undefined,
    emitSurface: async () => assert.fail("revoked access must not open a card") });
  assert.equal(result.isError, true);
  assert.ok(JSON.stringify(result.content).includes("permanent deletes from chat are disabled"));
  assert.ok(JSON.stringify(result.content).includes("/admin/trash"));
});

test("BYOK a saved-setting revoke while the human reads the card prevents permanent deletion", async t => {
  const deps = createRouteDeps(); await grantChatDeletes(deps);
  const postId = "pdel-revoke-at-card";
  await seedTrashedPostAndStubPurgeTurn(t, deps, postId);
  const trashItemId = await trashRowFor(deps, postId);
  assert.ok(trashItemId);
  const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { contributions: firstPartyContributions(), installExtensions: false });
  const principal = await principalWithPermissions({ deps, permissions: ["content.read", "content.write"] }), run = { id: "pdel-revoke-at-card" };
  let cards = 0;
  const result = await surface.executeTool({ principal: principal, run: run, call: { name: "execute_delegated_tool", input: { toolId: PURGE_TOOL_ID, input: { trashItemId } } } }, { signal: undefined, emitSurface: async () => {
    cards++;
    await setSiteSetting({ deps: toWriteServiceDeps(deps), input: { namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE,
      key: ASSISTANT_PERMANENT_DELETES_KEY, scope: "workspace", value: { enabled: false, allowedToolIds: [PURGE_TOOL_ID] },
      workspaceId: deps.workspaceId, authWorkspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId } });
    const exchangeId = surface.surfaceExchanges.findTypedAnswerTarget({ principalId: principal.id, toolId: PURGE_TOOL_ID })!;
    assert.deepEqual(surface.surfaceExchanges.deliver({ exchangeId, principalId: principal.id, params: { decision: "confirm" } }, { toolId: PURGE_TOOL_ID }), { ok: true });
  } });
  assert.equal(cards, 1); assert.equal(result.isError, true);
  assert.ok(JSON.stringify(result.content).includes("permanent deletes from chat are disabled"));
  assert.equal(await trashRowFor(deps, postId), trashItemId);
});

test(`${BYOK_TURN_PATH} delivers the top plugin's guidance, then an explicit read loads it again through the real delegated tool surface`, async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'byok-hint-plugins-'));
  t.after(() => forceRemove(cwd));
  const layout = resolveAgentPluginLayout({ siteDir: resolveSiteRoot({ env: {}, cwd: cwd }) }, { env: {} });
  const deps = createRouteDeps();
  deps.agentPluginLayout = layout;
  const archive = new Uint8Array(Buffer.from('byok-hint-fixture'));
  const installed = await installAgentPlugin({ archive, expectedSha256: createHash('sha256').update(archive).digest('hex'), layout, workspaceId: deps.workspaceId,
    archiveReader: { async *entries() {
      for (const [entryPath, content] of [
        ['plugin.json', JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'synthetic-hint', version: '1.0.0', keywords: ['holography'], extensions: { tovu: { id: 'test/synthetic-hint', displayName: 'Holography Author', provides: ['theme-authoring'] } } })],
        ['skills/synthetic-hint/SKILL.md', '---\nname: synthetic-hint\ndescription: Holography guidance\n---\nFollow the unique BYOK holography discipline.'],
      ] as const) {
        const bytes = new TextEncoder().encode(content);
        yield { entryPath, kind: 'file' as const, declaredSize: bytes.length, async *openReadStream() { yield bytes; } };
      }
    } },
  });
  await recordBundledAgentPluginDigests({ workspaceRoot: layout.forWorkspace({ workspaceId: deps.workspaceId }).root, seeded: [{ pluginId: installed.pluginId, archiveDigest: installed.archiveDigest }] });
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  let calls = 0;
  const providerUrl = await stubProvider(t, (count, body) => {
    calls++;
    if (count === 1) {
      // Why: Jini delivers a fresh query's single top match in full (3665df68, owner decision 2026-10-18), so the first prompt already carries the guidance; the explicit read below still returns it in full (7f730e4b).
      assert.match(JSON.stringify(body.system), /<<AGENT_PLUGIN pluginId=/);
      assert.match(JSON.stringify(body.system), /Follow the unique BYOK holography discipline/);
      return sseBody(messageStart(), toolUseBlock(0, 'hint_load', 'execute_delegated_tool', { toolId: 'load_agent_plugin', input: { pluginId: 'synthetic-hint' } }), messageDelta('tool_use'), messageStop());
    }
    assert.equal(count, 2);
    assert.match(JSON.stringify(body.messages), /Follow the unique BYOK holography discipline/);
    return sseBody(messageStart('hint_done'), textBlock(0, 'Loaded holography.'), messageDelta('end_turn'), messageStop());
  });
  const response = await postByokTurn(baseUrl, cookie, { ...BYOK_BODY, messages: [{ role: 'user', content: 'Design holography' }], userPrompt: 'Design holography', conversationId: 'hint-conversation', byok: { ...BYOK_BODY.byok, baseUrl: providerUrl } });
  assert.equal(response.status, 200);
  const frames = parseSseFrames(await response.text());
  // Surface the route's actual refusal before a downstream zero-call assertion hides its cause.
  assert.deepEqual(frames.filter(frame => frame.event === 'error'), []);
  assert.equal(calls, 2);
  assert.equal(frames.some(frame => frame.event === 'error'), false);
  const usage = frames.filter(frame => frame.event === 'agent' && frame.payload.type === 'agent_plugins');
  assert.equal(usage.length, 1, 'one delivered primary publishes exactly one usage event');
  assert.deepEqual(usage[0]!.payload.plugins, [{ id: 'synthetic-hint', name: 'Holography Author' }]);
});

for (const [status, guidance] of [
  [401, /API key/i],
  [429, /rate limit/i],
  [500, /provider/i],
  [503, /provider/i],
] as const) {
  test(`API chat explains provider status ${status} and offers a recovery step`, async t => {
    const { baseUrl, cookie } = await bootAuthenticated(createApp(createRouteDeps()), t);
    const providerUrl = await stubProvider(t, () => ({
      status, body: JSON.stringify({ error: { message: "Fixture rejection" } }),
    }));
    const response = await postByokTurn(baseUrl, cookie, {
      messages: [{ role: "user", content: "Continue the outline." }],
      byok: { protocol: "openai", apiKey: "made-up-local-key", model: "codex", baseUrl: providerUrl },
    });
    assert.equal(response.status, 200);
    const frames = parseSseFrames(await response.text());
    const errors = frames.filter(frame => frame.event === "error");
    assert.equal(errors.length, 1);
    const failure = errors[0]?.payload;
    assert.ok(failure, "The provider should emit a failure frame");
    assert.match(String(failure.message), guidance);
    assert.ok(String(failure.message).includes(String(failure.errorId)), "The failure message should include the incident reference");
    assert.match(String(failure.action), status === 401 ? /key/i : /try/i);
    assert.equal(frames.at(-1)?.payload.reason, "error");
  });
}

test("API chat uses the selected model after Save key and reload", async t => {
  const deps = createRouteDeps();
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const endpoint = await stubProvider(t, (_count, body, request) => {
    assert.equal(body.model, "codex");
    assert.ok(request.headers.authorization === "Bearer made-up-local-key", "The provider should receive the selected API credential");
    return sseBody(openAiTextChunk("Ready"), openAiFinishChunk("stop"), openAiDone());
  });
  const { cliKeyWriter, cliKeyStatus } = await import("#src/assistant/cli-provider-keys");
  const principalId = await deps.ownerPrincipalId;
  const agentId = "opencode";
  const cliKey = "made-up-cli-only-key";
  await cliKeyWriter(deps)({ principalId, agentId, providerId: "openai", envName: "OPENAI_API_KEY", value: cliKey });
  const selection = { protocol: "openai", baseUrl: endpoint };
  const saved = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/assistant/execution-credential?providerId=openai`, {
    method: "PUT", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ ...selection, providerId: "openai", apiKey: "made-up-local-key" }),
  });
  assert.equal(saved.status, 200);
  const receipt = await saved.text();
  assert.ok(!receipt.includes(cliKey) && !receipt.includes("made-up-local-key"), "The save response should contain no credential values");
  const status = await cliKeyStatus(deps, principalId, { agentId });
  assert.ok(status.savedProviderIds.includes("openai"), "The CLI provider should remain configured");
  assert.ok(!JSON.stringify(status).includes(cliKey), "Provider status should contain no credential values");
  const turn = (baseUrlOverride: string) => postByokTurn(baseUrl, cookie, {
    messages: [{ role: "user", content: "Continue the draft." }],
    byok: { ...selection, baseUrl: baseUrlOverride, apiKey: "", model: "codex" },
  });
  const other = await turn(`${endpoint}/other`);
  assert.equal(other.status, 400);
  await other.body?.cancel();
  const reply = await turn(endpoint);
  assert.equal(reply.status, 200);
  const transcript = await reply.text();
  assert.ok(!transcript.includes(cliKey) && !transcript.includes("made-up-local-key"), "Chat events should contain no credential values");
  const frames = parseSseFrames(transcript);
  assert.deepEqual(frames.filter(f => f.payload.type === "text_delta").map(f => f.payload.delta), ["Ready"]);
});
