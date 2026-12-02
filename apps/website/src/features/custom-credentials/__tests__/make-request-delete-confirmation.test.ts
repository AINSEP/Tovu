import { invalidatePublishCredentialCompatibility } from '#src/features/deployments/publish-credentials/store';
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError, type SurfaceEmission, type SurfaceEmitter, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import { MCP_UI_EXPIRES_AT_META_KEY, MCP_UI_MIME_TYPE } from "@jini-ai/protocol/mcp-ui";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "../../webhooks/keyring.env.js";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import { InMemoryCustomCredentialSetRepo } from "../repo.memory.js";
import { createCustomCredential, type CustomCredentialWriteDeps } from "../store.js";
import { InMemoryCredentialedRequestAuditLog } from "../credentialed-request.js";
import { buildCustomCredentialsRegistrations, type CustomCredentialsToolDeps } from "../tool-registrations.js";
import type { HttpClientPort, HttpRequest, HttpResponse } from "../../../platform/http/index.js";
import { loadFixtureAuthSchemes } from "./fixture-auth-schemes.fixture.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { unusedSourceControlWrite } from "#src/features/source-control/__tests__/write-port.support";
import { bindPublishCompatibility } from "@jini-ai/devops/deploy/site/publish-credentials/compatibility-port";
import { CredentialedRequestTransportError } from "@jini-ai/integrations/credentialed-http";


/**
 * @file Certification of `custom_credential_make_request`'s DELETE confirmation gate
 * (`tool-registrations.ts`, 2026-08-31 owner decision), previously uncovered. Mirrors
 * `features/post/__tests__/agent-tools.delete-confirmation.test.ts`'s own mechanism — a real
 * `SurfaceExchangeStore` plus `surfaceExchanges.deliver(...)` to simulate the human's click, never a
 * hand-rolled fake — adapted to this domain's `CredentialedRequestDeclinedResult` shape and its own
 * distinct property: GET/POST/PUT/PATCH run with NO ceremony at all, and only DELETE is gated.
 *
 * The property this file is responsible for: **a declined, expired, or abandoned DELETE must never
 * decrypt the credential or reach the guarded HTTP client.** `resolveRequestTarget`
 * (`credentialed-request.ts`) validates the label and url — non-decrypting — before the dialog is
 * ever raised; only a CONFIRMED delete goes on to decrypt and send. {@link TrackingSecretSealer}
 * wraps the real `AesGcmSecretSealer` (never a plaintext-passthrough double — the point is proving
 * the REAL decrypt path is or is not reached) and counts `open()` calls so a test can assert zero
 * decrypts for every non-confirmed outcome, exactly as the task's own priority names.
 */

const WORKSPACE_ID = "ws-cred-delete";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-08-31T00:00:00.000Z";
const TOOL_ID = "custom_credential_make_request";

/** Wraps a real `SecretSealerPort` and counts calls — lets a test assert "never decrypted" against
 *  the REAL AES-GCM path rather than a fake that could hide a wiring bug. See this file's header. */
class TrackingSecretSealer implements SecretSealerPort {
  sealCalls = 0;
  openCalls = 0;
  constructor(private readonly inner: SecretSealerPort) {}
  seal(input: Parameters<SecretSealerPort["seal"]>[0]): ReturnType<SecretSealerPort["seal"]> {
    this.sealCalls += 1;
    return this.inner.seal(input);
  }
  open(input: Parameters<SecretSealerPort["open"]>[0], optional: Parameters<SecretSealerPort["open"]>[1] = {}): ReturnType<SecretSealerPort["open"]> {
    this.openCalls += 1;
    return this.inner.open(input, optional);
  }
}

/** Scripted `HttpClientPort` double — same shape `credentialed-request.unit.test.ts`'s own
 *  `FakeHttpClient` uses; kept local rather than shared because that file's double is not exported
 *  (each test file owns its own fixtures, per this codebase's own convention). */
class FakeHttpClient implements HttpClientPort {
  readonly calls: HttpRequest[] = [];
  private readonly responses: (HttpResponse | Error)[];
  private cursor = 0;
  constructor(responses: (HttpResponse | Error)[] = [{ status: 204, headers: {}, bodyText: "" }]) {
    this.responses = responses;
  }
  async send(request: HttpRequest): Promise<HttpResponse> {
    this.calls.push(request);
    const next = this.responses[Math.min(this.cursor, this.responses.length - 1)];
    this.cursor += 1;
    if (next instanceof Error) throw next;
    return next;
  }
}

function fakeRouteDeps(options: { allow?: boolean; httpResponses?: (HttpResponse | Error)[] } = {}) {
  let allow = options.allow ?? true;
  const repo = new InMemoryCustomCredentialSetRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new TrackingSecretSealer(new AesGcmSecretSealer({ keyring }));
  const httpClient = new FakeHttpClient(options.httpResponses);
  const audit = new InMemoryCredentialedRequestAuditLog();
  const authorizeCalls: Array<Record<string, unknown>> = [];

  const deps: CustomCredentialsToolDeps = {
    loadSourceControlProviders: async () => ({ list: () => [], get: () => undefined, refusals: [] }),
    sourceControlWrite: unusedSourceControlWrite(),
    publishCompatibility: bindPublishCompatibility({ invalidatePublishCredentialCompatibility: invalidatePublishCredentialCompatibility, source: {} }),
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse(NOW) },
    customCredentialSetRepo: repo,
    siteAssistantSecretSealer: sealer,
    siteAssistantSecretKeyring: keyring,
    idGen: (() => {
      let n = 0;
      return { newId: () => `deps-cred-${++n}` };
    })(),
    customCredentialsHttpClient: httpClient,
    // The example-host fixture plugin's scheme rules from source, shaped as a bundled plugin ships them.
    loadAuthSchemes: loadFixtureAuthSchemes,
    customCredentialsAudit: audit,
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  };

  const writeDeps: CustomCredentialWriteDeps = {
    repo,
    sealer,
    keyring,
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: (() => {
      let n = 0;
      return { newId: () => `cred-${++n}` };
    })(),
  };

  return { deps, repo, sealer, httpClient, audit, authorizeCalls, writeDeps, setAllow: (value: boolean) => { allow = value; } };
}

/** Seeds one real, decryptable `example-host.io` credential — the multi-host motivating case — so the
 *  confirmed-DELETE test can prove a real Authorization header actually reaches the guarded client. */
async function seedExampleHost(writeDeps: CustomCredentialWriteDeps) {
  await createCustomCredential(writeDeps, {
    workspaceId: WORKSPACE_ID,
    label: "example-host.io",
    category: "ops",
    baseUrl: "https://api.example-host.io",
    additionalHosts: ["https://machines.example-host.dev"],
    connection: { token: "example-host-secret-token" },
  });
  // The authorized setup save now unseals to derive its safe token hint (C3, 2026-10-07).
  // Count only the request under test, retaining zero-decrypt assertions for unconfirmed DELETEs.
  assert.ok(writeDeps.sealer instanceof TrackingSecretSealer);
  writeDeps.sealer.openCalls = 0;
}

function buildRegistrations(deps: CustomCredentialsToolDeps, surfaceExchanges: SurfaceExchangeStore): Map<string, ToolRegistration> {
  return new Map(buildCustomCredentialsRegistrations(deps, { surfaceExchanges }).map((r) => [r.descriptor.id, r]));
}

/** Checked registry lookup — mirrors `agent-tools.delete-confirmation.test.ts`'s own `tool()`. */
function tool(registrations: Map<string, ToolRegistration>, id: string): ToolRegistration {
  const found = registrations.get(id);
  assert.ok(found, `expected '${id}' to be wired`);
  return found;
}

interface CallOptions {
  input?: unknown;
  emitSurface?: SurfaceEmitter;
  signal?: AbortSignal;
}

function call(registration: ToolRegistration, options: CallOptions = {}) {
  const ctx: ToolExecutionContext = {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input: options.input ?? { label: "example-host.io", method: "DELETE", url: "https://api.example-host.io/v1/apps/my-app" },
    signal: options.signal ?? new AbortController().signal,
  };
  return registration.handler(ctx, options.emitSurface ? { emitSurface: options.emitSurface } : {});
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — mirrors
 *  `agent-tools.delete-confirmation.test.ts`'s own `exchangeIdFromSurface`. */
function exchangeIdFromSurface(surface: unknown): string {
  const html = (surface as { payload: { resource: UIResource } }).payload.resource.resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

function actionFromDialog(ui: UIResource, action: "confirm" | "cancel") {
  const match = ui.resource.text.match(/var PLAN = (.+);/);
  assert.ok(match, "the rendered dialog must include its button actions");
  const plan = JSON.parse(match[1]!);
  assert.equal(plan[action].toolName, TOOL_ID);
  assert.match(ui.resource.text, new RegExp(`data-mcpui-action="${action}"`));
  return plan[action].params as Record<string, unknown>;
}

/** Raises the DELETE dialog and returns everything a test needs to answer it. */
async function raiseDialog(deleteTool: ToolRegistration, input: Record<string, unknown> = { label: "example-host.io", method: "DELETE", url: "https://api.example-host.io/v1/apps/my-app" }) {
  const emitted: unknown[] = [];
  const pending = call(deleteTool, { input, emitSurface: async (s) => void emitted.push(s) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1, "the dialog must be emitted before the call parks");
  const ui = (emitted[0] as { payload: { resource: UIResource } }).payload.resource;
  // Like every requireHumanConfirm card: the exchange deadline, so the chat can count it down.
  assert.ok(Number(ui.resource._meta?.[MCP_UI_EXPIRES_AT_META_KEY]) > Date.now(), "the dialog must carry its countdown deadline");
  const exchangeId = exchangeIdFromSurface(emitted[0]);
  return { pending, ui, exchangeId };
}

// ---------------------------------------------------------------------------
// 1. The call parks, the dialog names exactly what is about to be sent, and nothing is sent yet
// ---------------------------------------------------------------------------

test("the call stays open after the dialog is shown, and nothing is decrypted or sent while it is pending", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildRegistrations(deps, surfaceExchanges);
  const deleteTool = tool(registrations, TOOL_ID);

  const { pending, ui, exchangeId } = await raiseDialog(deleteTool);

  assert.equal(ui.type, "resource");
  assert.equal(ui.resource.mimeType, MCP_UI_MIME_TYPE);
  assert.equal(surfaceExchanges.size(), 1);
  assert.equal(
    await Promise.race([pending, Promise.resolve("still-waiting" as const)]),
    "still-waiting",
    "the agent's call must not return before the human answers"
  );
  assert.equal(sealer.openCalls, 0, "the credential must not be decrypted while the dialog is only pending");
  assert.equal(httpClient.calls.length, 0);

  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision: "cancel" } }, { toolId: TOOL_ID });
  await pending;
});

test("the dialog names exactly what is about to be sent — label, resolved host, method, and path", async () => {
  const { deps, writeDeps, httpClient } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const url = "https://api.example-host.io/v1/apps/my-app?force=true&destroy_volumes=true";
  const { ui, exchangeId, pending } = await raiseDialog(deleteTool, { label: "example-host.io", method: "DELETE", url });

  assert.match(ui.resource.text, /example-host\.io/);
  assert.match(ui.resource.text, /api\.example-host\.io/);
  assert.match(ui.resource.text, /DELETE/);
  assert.match(ui.resource.text, /\/v1\/apps\/my-app/);
  assert.match(ui.resource.text, /irreversible/i);
  assert.match(ui.resource.text, /<dt>Credential<\/dt><dd>example-host\.io<\/dd>/);
  assert.match(ui.resource.text, /<dt>Host<\/dt><dd>api\.example-host\.io<\/dd>/);
  assert.match(ui.resource.text, /<dt>Method<\/dt><dd>DELETE<\/dd>/);
  assert.match(ui.resource.text, /<dt>Path<\/dt><dd>\/v1\/apps\/my-app\?force=true&amp;destroy_volumes=true<\/dd>/);

  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: actionFromDialog(ui, "confirm") }, { toolId: TOOL_ID });
  assert.equal((await pending as { executed: boolean }).executed, true);
  assert.equal(httpClient.calls.length, 1);
  assert.equal(httpClient.calls[0]!.url, url, "the displayed query parameters must also be sent");
});

test("the dialog names a url resolved through additionalHosts exactly the same way as its base host", async () => {
  const { deps, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { ui, exchangeId, pending } = await raiseDialog(deleteTool, { label: "example-host.io", method: "DELETE", url: "https://machines.example-host.dev/v1/apps/my-app/machines/m1" });

  assert.match(ui.resource.text, /machines\.example-host\.dev/);
  assert.match(ui.resource.text, /\/v1\/apps\/my-app\/machines\/m1/);

  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision: "cancel" } }, { toolId: TOOL_ID });
  await pending;
});

// ---------------------------------------------------------------------------
// 2. The model's own schema cannot complete the delete on its own
// ---------------------------------------------------------------------------

test("the model's own schema publishes only label/method/url/headers/body — no decision or exchange-id field", async () => {
  const { deps, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const schema = deleteTool.descriptor.inputSchema as { properties: object; additionalProperties?: boolean };
  assert.deepEqual(Object.keys(schema.properties).sort(), ["body", "headers", "label", "method", "url"]);
  assert.equal(schema.additionalProperties, false);
});

// ---------------------------------------------------------------------------
// 3. Confirm, cancel, and the two no-answer outcomes — and, critically, decrypt-avoidance
// ---------------------------------------------------------------------------

test("confirm: the human's click performs the real DELETE (decrypting exactly once) and the SAME call reports it to the agent", async () => {
  const { deps, sealer, httpClient, audit, writeDeps } = fakeRouteDeps({ httpResponses: [{ status: 204, headers: {}, bodyText: "" }] });
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { ui, exchangeId, pending } = await raiseDialog(deleteTool);
  const params = actionFromDialog(ui, "confirm");
  assert.equal(params[SURFACE_EXCHANGE_ID_PARAM], exchangeId);
  const delivered = surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params }, { toolId: TOOL_ID });
  assert.deepEqual(delivered, { ok: true });

  const result = (await pending) as { executed: true; status: number; headers: Record<string, string>; bodyText: string };
  assert.equal(result.executed, true);
  assert.equal(result.status, 204);

  assert.equal(httpClient.calls.length, 1);
  const sent = httpClient.calls[0]!;
  assert.equal(sent.method, "DELETE");
  assert.equal(sent.url, "https://api.example-host.io/v1/apps/my-app");
  assert.equal(sent.headers.Authorization, "Bearer example-host-secret-token");
  assert.equal(sealer.openCalls, 1, "a confirmed DELETE decrypts exactly once");

  assert.equal(audit.entries.length, 1);
  assert.equal(audit.entries[0]!.method, "DELETE");
  assert.ok(!JSON.stringify(audit.entries).includes("example-host-secret-token"));
});

test("cancel: a declined DELETE NEVER decrypts and NEVER touches the guarded HTTP client — the SAME call reports the cancellation", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { ui, exchangeId, pending } = await raiseDialog(deleteTool);
  const params = actionFromDialog(ui, "cancel");
  assert.equal(params[SURFACE_EXCHANGE_ID_PARAM], exchangeId);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params }, { toolId: TOOL_ID });

  const result = await pending;
  assert.deepEqual(result, { executed: false, cancelled: true });
  assert.equal(sealer.openCalls, 0, "a cancelled DELETE must never decrypt the credential");
  assert.equal(sealer.sealCalls, 1, "the only seal() call is from seedExampleHost's own setup, not from the cancelled DELETE");
  assert.equal(httpClient.calls.length, 0, "a cancelled DELETE must never reach the guarded HTTP client");
});

// ---------------------------------------------------------------------------
// 3a. Fail-closed default: a delivery that does not SAY "confirm" must never decrypt or send
// (regression for the fail-open default that let a bare/garbled delivery through as a
// confirm — see `resolveMakeRequestDeleteDecision`'s own inverted default).
// ---------------------------------------------------------------------------

test("an answer with no 'decision' field at all is NOT confirm — never decrypts, never sends", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { exchangeId, pending } = await raiseDialog(deleteTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: {} }, { toolId: TOOL_ID });

  assert.deepEqual(await pending, { executed: false, cancelled: true });
  assert.equal(sealer.openCalls, 0, "a missing decision must never decrypt the credential");
  assert.equal(httpClient.calls.length, 0, "a missing decision must never reach the guarded HTTP client");
});

test("an answer with a non-string 'decision' is NOT confirm — never decrypts, never sends", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { exchangeId, pending } = await raiseDialog(deleteTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision: true } }, { toolId: TOOL_ID });

  assert.deepEqual(await pending, { executed: false, cancelled: true });
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

test("an answer with an empty-string 'decision' is NOT confirm — never decrypts, never sends", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { exchangeId, pending } = await raiseDialog(deleteTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision: "" } }, { toolId: TOOL_ID });

  assert.deepEqual(await pending, { executed: false, cancelled: true });
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

test("an answer with an unrecognised 'decision' string is NOT confirm — never decrypts, never sends", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { exchangeId, pending } = await raiseDialog(deleteTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision: "yes" } }, { toolId: TOOL_ID });

  assert.deepEqual(await pending, { executed: false, cancelled: true });
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

test("an unanswered dialog expires and reports {executed:false, cancelled:false, reason:'expired'} — never decrypts, never sends", { timeout: 5_000 }, async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  let now = Date.parse(NOW);
  const timers = new Map<number, () => void>();
  const surfaceExchanges = createSurfaceExchangeStore({
    scheduler: { schedule: ({ delayMs, callback }) => { timers.set(delayMs, callback); return () => { timers.delete(delayMs); }; } },
    clock: { nowMs: () => now }, idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui",
  }, { idleTtlMs: 1000 });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const emitted = Promise.withResolvers<SurfaceEmission>();
  const pending = call(deleteTool, { emitSurface: async (surface) => emitted.resolve(surface) });
  await Promise.race([emitted.promise, pending.then(() => assert.fail("DELETE settled before emitting a dialog"))]);
  assert.equal(surfaceExchanges.size(), 1);
  const expire = timers.get(1000);
  assert.ok(expire, "the visible dialog must have an idle-expiry timer");
  now += 1000;
  expire();

  const result = await pending;
  assert.deepEqual(result, { executed: false, cancelled: false, reason: "expired" });
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

test("a cancelled run abandons the dialog and reports {executed:false, cancelled:false, reason:'abandoned'} — never decrypts, never sends", { timeout: 5_000 }, async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);
  const controller = new AbortController();

  const emitted = Promise.withResolvers<SurfaceEmission>();
  const pending = call(deleteTool, { emitSurface: async (surface) => emitted.resolve(surface), signal: controller.signal });
  await Promise.race([emitted.promise, pending.then(() => assert.fail("DELETE settled before emitting a dialog"))]);
  assert.equal(surfaceExchanges.size(), 1);

  controller.abort();

  const result = await pending;
  assert.deepEqual(result, { executed: false, cancelled: false, reason: "abandoned" });
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

// A run already cancelled before the dialog would open: without the pre-dialog abort check the dialog
// opens after the abort (whose listener then never fires) and the call waits out the whole expiry.
// The short TTL makes that regression an 'expired' result instead of a hang.
test("a run cancelled before the DELETE dialog opens returns {executed:false, cancelled:false, reason:'abandoned'} at once — no dialog, no decrypt, no send", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 50 });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);
  const controller = new AbortController();
  controller.abort();
  const emitted: unknown[] = [];

  const result = await call(deleteTool, { emitSurface: async (surface) => void emitted.push(surface), signal: controller.signal });

  assert.deepEqual(result, { executed: false, cancelled: false, reason: "abandoned" });
  assert.equal(emitted.length, 0);
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

// ---------------------------------------------------------------------------
// 4. No emit seam: fail closed rather than degrade — no dialog, no decrypt, no send
// ---------------------------------------------------------------------------

test("with no emitSurface, a DELETE is refused outright with the exact fail-closed message — no exchange, no decrypt, no send", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  await assert.rejects(
    () => call(deleteTool),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(
        err.message,
        "custom_credential_make_request: this execution context has no interactive confirmation channel " +
          "(no emitSurface), so a DELETE cannot be gated here. Nothing was sent."
      );
      return true;
    }
  );
  assert.equal(surfaceExchanges.size(), 0, "no emit seam means no exchange was ever opened");
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

// ---------------------------------------------------------------------------
// 5. Authorization and target validation — both checked before any dialog is raised
// ---------------------------------------------------------------------------

test("a denied principal never even sees a dialog, and the credential is never decrypted", async () => {
  const { deps, sealer, httpClient, authorizeCalls, writeDeps } = fakeRouteDeps({ allow: false });
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  await assert.rejects(() => call(deleteTool), /is not authorized for 'custom-credentials\.write'/);
  assert.equal(surfaceExchanges.size(), 0, "a denied principal must never get a dialog opened for them");
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
  assert.equal(authorizeCalls[0]?.permission, "custom-credentials.write");
});

test("an unknown label is refused as not-found before any dialog is raised", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  // A `ToolInputError` since 2026-09-16: the map-level model-facing wrap re-classified
  // `CustomCredentialNotFoundError` so the real reason was not redacted on its way to the model.
  // Credential setup now returns a diagnostic; DELETE is still not dispatched or confirmed here.
  const result = await call(deleteTool, { input: { label: "does-not-exist", method: "DELETE", url: "https://api.example-host.io/v1/apps" } }) as { credentialSetup: unknown };
  assert.deepEqual(result.credentialSetup, {
    setupToolId: "credential_save", remedyToolId: "credential_save", prefill: { kind: "api", label: "does-not-exist", baseUrl: "https://api.example-host.io" },
    hint: "A missing or rejected credential may be fixed by saving it through the secure card.",
  });
  assert.equal(surfaceExchanges.size(), 0, "an unresolvable target must never raise a dialog");
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

test("an off-allowlist url is refused with the exact validation message before any dialog is raised, and never decrypts", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  await assert.rejects(
    () => call(deleteTool, { input: { label: "example-host.io", method: "DELETE", url: "https://evil.example.com/steal" } }),
    (err: unknown) => {
      // A `ToolInputError` since 2026-09-16 — see the not-found case above.
      assert.ok(err instanceof ToolInputError);
      assert.equal(
        (err as Error).message,
        "CUSTOM_CREDENTIALS_REQUEST_REJECTED: url 'https://evil.example.com/steal' resolves to origin 'https://evil.example.com', which is not one of this credential's saved hosts (https://api.example-host.io, https://machines.example-host.dev) — add it to this credential in the Access Tokens form first"
      );
      return true;
    }
  );
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(sealer.openCalls, 0);
  assert.equal(httpClient.calls.length, 0);
});

// ---------------------------------------------------------------------------
// 6. GET/POST/PUT/PATCH run with NO ceremony at all — this domain's own distinction from `post`'s
// gate, which applies to every mutation. Proven by NOT supplying emitSurface at all: a gated verb
// would fail-closed exactly like the test above; these must not.
// ---------------------------------------------------------------------------

test("GET runs immediately with no confirmation, no emitSurface required, and the credential decrypts exactly once", async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps({ httpResponses: [{ status: 200, headers: {}, bodyText: "{}" }] });
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const getTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const result = await call(getTool, { input: { label: "example-host.io", method: "GET", url: "https://api.example-host.io/v1/apps/my-app" } });

  assert.deepEqual((result as { executed: boolean }).executed, true);
  assert.equal(httpClient.calls.length, 1);
  assert.equal(httpClient.calls[0]!.method, "GET");
  assert.equal(sealer.openCalls, 1);
  assert.equal(surfaceExchanges.size(), 0, "GET must never open a confirmation exchange");
});

test("the tool reads its token scheme rules through the injected loadAuthSchemes, for this workspace", async () => {
  const { deps, httpClient, writeDeps } = fakeRouteDeps({ httpResponses: [{ status: 200, headers: {}, bodyText: "{}" }] });
  await seedExampleHost(writeDeps);
  const seen: string[] = [];
  const getTool = tool(
    buildRegistrations({ ...deps, loadAuthSchemes: async ({ workspaceId }) => (seen.push(workspaceId), loadFixtureAuthSchemes()) }, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })),
    TOOL_ID,
  );

  await call(getTool, { input: { label: "example-host.io", method: "GET", url: "https://api.example-host.io/v1/apps/my-app" } });

  assert.deepEqual(seen, [WORKSPACE_ID]);
  assert.equal(httpClient.calls.length, 1);
});

test("POST runs immediately with no confirmation and sends the given body", async () => {
  const { deps, httpClient, writeDeps } = fakeRouteDeps({ httpResponses: [{ status: 201, headers: {}, bodyText: '{"id":"m1"}' }] });
  await seedExampleHost(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const postTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const result = await call(postTool, { input: { label: "example-host.io", method: "POST", url: "https://api.example-host.io/v1/apps/my-app/machines", body: '{"config":{}}' } });

  assert.deepEqual((result as { executed: boolean; status: number }).executed, true);
  assert.equal((result as { status: number }).status, 201);
  assert.equal(httpClient.calls[0]!.body, '{"config":{}}');
  assert.equal(surfaceExchanges.size(), 0);
});

test("PUT and PATCH also run immediately with no confirmation", async () => {
  for (const method of ["PUT", "PATCH"] as const) {
    const { deps, httpClient, writeDeps } = fakeRouteDeps({ httpResponses: [{ status: 200, headers: {}, bodyText: "{}" }] });
    await seedExampleHost(writeDeps);
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
    const reqTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

    const result = await call(reqTool, { input: { label: "example-host.io", method, url: "https://api.example-host.io/v1/apps/my-app", body: "{}" } });

    assert.equal((result as { executed: boolean }).executed, true, `${method} must run immediately`);
    assert.equal(httpClient.calls[0]!.method, method);
    assert.equal(surfaceExchanges.size(), 0, `${method} must never open a confirmation exchange`);
  }
});


test("a grant revoked while DELETE approval is open refuses the approved request without decrypting", async () => {
  const { deps, sealer, httpClient, writeDeps, setAllow } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { pending, exchangeId } = await raiseDialog(tool(buildRegistrations(deps, exchanges), TOOL_ID));
  setAllow(false);
  assert.deepEqual(exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { decision: "confirm" } }, { toolId: TOOL_ID }), { ok: true });
  await assert.rejects(pending, /not authorized/);
  assert.equal(sealer.openCalls, 0);
  assert.deepEqual(httpClient.calls, []);
  assert.equal(exchanges.size(), 0);
});

test("an abort during approved DELETE reauthorization prevents decryption and sending", { timeout: 5_000 }, async () => {
  const { deps, sealer, httpClient, writeDeps } = fakeRouteDeps();
  await seedExampleHost(writeDeps);
  const controller = new AbortController();
  let authorizations = 0;
  const authorize = deps.authorize;
  const routeDeps = { ...deps, authorize: async (input: Parameters<typeof authorize>[0]) => {
    const result = await authorize(input);
    if (++authorizations === 2) controller.abort();
    return result;
  } };
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  let emissions = 0;
  const emitted = Promise.withResolvers<SurfaceEmission>();
  const pending = call(tool(buildRegistrations(routeDeps, exchanges), TOOL_ID), { signal: controller.signal,
    emitSurface: async (surface) => { emissions++; emitted.resolve(surface); } });
  const dialog = await Promise.race([emitted.promise, pending.then(() => assert.fail("DELETE settled before emitting a dialog"))]);
  assert.equal(emissions, 1);
  assert.equal(exchanges.size(), 1);
  assert.deepEqual(exchanges.deliver({ exchangeId: exchangeIdFromSurface(dialog), principalId: PRINCIPAL_ID,
    params: { decision: "confirm" } }, { toolId: TOOL_ID }), { ok: true });
  assert.deepEqual(await pending, { executed: false, cancelled: false, reason: "abandoned" });
  assert.equal(authorizations, 2);
  assert.equal(sealer.openCalls, 0);
  assert.deepEqual(httpClient.calls, []);
});

test("a failed approved DELETE is audited once; retry requires a fresh confirmation and sends the same request", async () => {
  const { deps, sealer, httpClient, audit, writeDeps } = fakeRouteDeps({
    httpResponses: [new Error("upstream disconnected"), { status: 204, headers: {}, bodyText: "" }],
  });
  await seedExampleHost(writeDeps);
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deleteTool = tool(buildRegistrations(deps, exchanges), TOOL_ID);
  const first = await raiseDialog(deleteTool);
  const rejected = assert.rejects(first.pending, (error: unknown) => {
    assert.ok(error instanceof CredentialedRequestTransportError);
    assert.equal(error.message, "request to 'example-host.io' failed: upstream disconnected");
    return true;
  });
  assert.deepEqual(exchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID,
    params: actionFromDialog(first.ui, "confirm") }, { toolId: TOOL_ID }), { ok: true });
  await rejected;
  const sent = { method: "DELETE", url: "https://api.example-host.io/v1/apps/my-app",
    headers: { Authorization: "Bearer example-host-secret-token" }, timeoutMs: 10_000 };
  const failedAudit = { label: "example-host.io", host: "api.example-host.io", method: "DELETE", status: 0, bodyBytes: 0, at: NOW };
  assert.deepEqual(httpClient.calls, [sent]);
  assert.deepEqual(audit.entries, [failedAudit]);
  assert.equal(sealer.openCalls, 1);
  assert.equal(exchanges.size(), 0);

  const retry = await raiseDialog(deleteTool);
  assert.notEqual(retry.exchangeId, first.exchangeId);
  assert.equal(exchanges.size(), 1);
  assert.deepEqual(httpClient.calls, [sent], "retry must wait for its own human confirmation");
  assert.equal(sealer.openCalls, 1);
  assert.deepEqual(exchanges.deliver({ exchangeId: retry.exchangeId, principalId: PRINCIPAL_ID,
    params: actionFromDialog(retry.ui, "confirm") }, { toolId: TOOL_ID }), { ok: true });
  const result = await retry.pending as { executed: boolean; status: number };
  assert.equal(result.executed, true);
  assert.equal(result.status, 204);
  assert.deepEqual(httpClient.calls, [sent, sent]);
  assert.deepEqual(audit.entries, [failedAudit, { ...failedAudit, status: 204 }]);
  assert.equal(sealer.openCalls, 2);
  assert.equal(exchanges.size(), 0);
});
