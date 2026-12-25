import { invalidatePublishCredentialCompatibility } from '#src/features/deployments/publish-credentials/store';
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { credentialSaveFixtureInput, credentialSaveFixtureRegistrations } from "../../../__tests__/support/credential-save.js";
import { credentialSaveCatalog, credentialSaveDerivedRisk } from "../credential-save-tool.js";
import assert from "node:assert/strict";
import test from "node:test";

import { createToolRegistry, type SurfaceEmitter, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";

import { MCP_UI_MIME_TYPE } from "@jini-ai/protocol/mcp-ui";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { describeInput } from "@jini-ai/daemon/tool-audit";
import { withToolAttemptAudit } from "../../../assistant/__tests__/fixtures/tool-audit.js";
import { startMcpUiToolCallsServer } from "#src/assistant/__tests__/support/mcp-ui-tool-calls-server";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { SURFACE_DISMISSED_PARAM, SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "../../webhooks/keyring.env.js";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import { InMemoryCustomCredentialSetRepo } from "../repo.memory.js";
import { customCredentialsAgentToolCatalog } from "../agent-tools.js";
import { createCustomCredential, resolveCustomCredentialByLabel, type CustomCredentialWriteDeps } from "../store.js";
import { buildApiCredentialSaveHandlers, buildCustomCredentialsRegistrations, type CustomCredentialsToolDeps } from "../tool-registrations.js";
import type { HttpClientPort, HttpRequest, HttpResponse } from "../../../platform/http/index.js";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { unusedSourceControlWrite } from "#src/features/source-control/__tests__/write-port.support";
import { bindPublishCompatibility } from "@jini-ai/devops/deploy/site/publish-credentials/compatibility-port";


/**
 * @file Certification of `custom_credential_set_token` (2026-09-01) — the MCP-UI surface that lets an
 * agent trigger setting/rotating a saved custom credential's TOKEN without the token ever passing
 * through the model's context. Mirrors `make-request-delete-confirmation.test.ts`'s own mechanism (a
 * real `SurfaceExchangeStore` plus `surfaceExchanges.deliver(...)` to simulate the human's submission,
 * never a hand-rolled fake) and `set-username-agent-tool.unit.test.ts`'s catalog/wiring/security-line
 * checks, adapted to this tool's `askThenReport`-driven form-then-outcome shape.
 *
 * The property this file is responsible for, above all others: **the token never reaches the model's
 * own call, the tool's own result, or the durable audit trail — only the sealed ciphertext.**
 * {@link TrackingSecretSealer} wraps the real `AesGcmSecretSealer` (never a plaintext-passthrough
 * double) so a test can assert the credential was genuinely re-sealed, and
 * `resolveCustomCredentialByLabel` (a real decrypt) is used to prove the NEW token actually landed —
 * proving the write happened is exactly as important as proving the token never leaked elsewhere.
 */

const WORKSPACE_ID = "ws-cred-set-token";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-01T00:00:00.000Z";
const TOOL_ID = "credential_save";

/** Same call-counting wrapper every sibling test file in this directory uses. */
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

/** `custom_credential_set_token` must never reach this — a call proves a real wiring bug: this tool
 *  seals a plaintext column pair, it has no legitimate reason to ever touch the network. */
class ExplodingHttpClient implements HttpClientPort {
  async send(_request: HttpRequest): Promise<HttpResponse> {
    throw new Error("custom_credential_set_token must never call the HTTP client");
  }
}

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  let allow = options.allow ?? true;
  const repo = new InMemoryCustomCredentialSetRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new TrackingSecretSealer(new AesGcmSecretSealer({ keyring }));
  const authorizeCalls: Array<Record<string, unknown>> = [];

  const deps: CustomCredentialsToolDeps = {
    loadAuthSchemes: async () => [],
    loadSourceControlProviders: async () => ({ list: () => [], get: () => undefined, refusals: [] }),
    sourceControlWrite: unusedSourceControlWrite(),
    publishCompatibility: bindPublishCompatibility({ invalidatePublishCredentialCompatibility: invalidatePublishCredentialCompatibility, source: {} }),
    workspaceId: WORKSPACE_ID,
    clock: createFakeClock({ startIso: NOW }),
    customCredentialSetRepo: repo,
    siteAssistantSecretSealer: sealer,
    siteAssistantSecretKeyring: keyring,
    idGen: (() => {
      let n = 0;
      return { newId: () => `cred-${++n}` };
    })(),
    customCredentialsHttpClient: new ExplodingHttpClient(),
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  };

  const writeDeps: CustomCredentialWriteDeps = {
    repo,
    sealer,
    keyring,
    clock: createFakeClock({ startIso: NOW }),
    idGen: (() => {
      let n = 0;
      return { newId: () => `cred-${++n}` };
    })(),
  };

  return { deps, repo, sealer, writeDeps, authorizeCalls, setAllow: (value: boolean) => { allow = value; } };
}

function buildRegistrations(deps: CustomCredentialsToolDeps, surfaceExchanges: SurfaceExchangeStore): Map<string, ToolRegistration> {
  return new Map(credentialSaveFixtureRegistrations({ registrations: buildCustomCredentialsRegistrations(deps, { surfaceExchanges }), adapters: { apiCreate: buildApiCredentialSaveHandlers({ routeDeps: deps, surfaces: { surfaceExchanges } }).create, apiRotate: buildApiCredentialSaveHandlers({ routeDeps: deps, surfaces: { surfaceExchanges } }).rotate } }).map((r) => [r.descriptor.id, r]));
}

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
    input: registration.descriptor.id === TOOL_ID ? credentialSaveFixtureInput({ input: options.input ?? { label: "name.com" }, kind: "api", rotation: true }) : options.input ?? { label: "name.com" },
    signal: options.signal ?? new AbortController().signal,
  };
  return registration.handler(ctx, options.emitSurface ? { emitSurface: options.emitSurface } : {});
}

/** Pulls the exchange id out of an emitted mcp-ui surface's HTML — mirrors
 *  `make-request-delete-confirmation.test.ts`'s own `exchangeIdFromSurface`. */
function exchangeIdFromSurface(surface: unknown): string {
  const html = (surface as { payload: { resource: UIResource } }).payload.resource.resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

/** Raises the token form and returns everything a test needs to answer it. */
async function raiseForm(setTokenTool: ToolRegistration, input: Record<string, unknown> = { label: "name.com" }) {
  const emitted: unknown[] = [];
  const pending = call(setTokenTool, { input, emitSurface: async (s) => void emitted.push(s) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1, "the form must be emitted before the call parks");
  const ui = (emitted[0] as { payload: { resource: UIResource } }).payload.resource;
  const exchangeId = exchangeIdFromSurface(emitted[0]);
  return { pending, ui, exchangeId, emitted };
}

async function seedNameCom(writeDeps: CustomCredentialWriteDeps, connection: { token: string; username?: string } = { token: "old-secret-token" }) {
  return createCustomCredential(writeDeps, {
    workspaceId: WORKSPACE_ID,
    label: "name.com",
    category: "hosting",
    baseUrl: "https://api.name.com",
    connection,
  });
}

// ---------------------------------------------------------------------------
// 1. Catalog + wiring + risk classification — no token field anywhere on the model-facing schema
// ---------------------------------------------------------------------------

test("custom_credential_set_token has a catalog entry gated on the WRITE permission, with a schema that has no token field at all", () => {
  const entry = credentialSaveCatalog.find((t) => t.name === TOOL_ID);
  assert.ok(entry, `expected '${TOOL_ID}' in customCredentialsAgentToolCatalog`);
  assert.equal(entry!.authorization.permission, "resolved-per-kind");
  const schema = entry!.inputSchema as { required: unknown[]; additionalProperties: boolean; properties: Record<string, unknown> };
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual([...schema.required], ["kind"]);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["baseUrl", "category", "kind", "label", "prefill", "reason", "target", "worksFor"]);
  assert.ok(!("token" in schema.properties));
});

test("custom_credential_set_token is classified as mutates-durable-state in this domain's own derived-risk map", () => {
  assert.equal(credentialSaveDerivedRisk.get(TOOL_ID), "mutates-durable-state");
});

test("custom_credential_set_token is wired to a real handler", () => {
  const { deps } = fakeRouteDeps();
  const registrations = buildRegistrations(deps, createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }));
  tool(registrations, TOOL_ID); // throws if missing
});

// ---------------------------------------------------------------------------
// 2. The model-issued call cannot smuggle a token in, and never receives one back
// ---------------------------------------------------------------------------

test("rejects a model-issued call carrying a token-ish field alongside label — no dialog is ever raised, and nothing decrypts", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.openCalls = 0;
  sealer.sealCalls = 0; // ignore the seed's own seal call

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  await assert.rejects(() => call(setTokenTool, { input: { label: "name.com", token: "sneaky-attempt-to-set-it-directly" } }));
  assert.equal(surfaceExchanges.size(), 0, "a malformed call must never raise a form");
  assert.equal(sealer.openCalls, 0);
  assert.equal(sealer.sealCalls, 0);
});

test("the tool's own result never echoes the submitted token, on success or failure", async () => {
  const { deps, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { pending, exchangeId } = await raiseForm(setTokenTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "brand-new-secret-token" } }, { toolId: TOOL_ID });
  const result = await pending;

  assert.deepEqual(result, { saved: true });
  assert.ok(!JSON.stringify(result).includes("brand-new-secret-token"), "the result must never contain the submitted token");
});

test("a submitted rotation reads metadata before owner lookup, seals afterward, then invalidates", async t => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  const events: string[] = [];
  const listByWorkspace = repo.listByWorkspace.bind(repo);
  t.mock.method(repo, "listByWorkspace", (input: Parameters<typeof listByWorkspace>[0]) => { events.push("metadata"); return listByWorkspace(input); });
  const seal = sealer.seal.bind(sealer);
  t.mock.method(sealer, "seal", (input: Parameters<typeof seal>[0]) => { events.push("seal"); return seal(input); });
  const routeDeps: CustomCredentialsToolDeps = { ...deps,
    get ownerPrincipalId() { events.push("owner"); return Promise.resolve(PRINCIPAL_ID); },
    publishCompatibility: { prepareInvalidation: async () => () => { events.push("invalidate"); } },
  };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { pending, exchangeId } = await raiseForm(tool(buildRegistrations(routeDeps, surfaceExchanges), TOOL_ID));
  events.length = 0;
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "rotated-token-after-owner" } }, { toolId: TOOL_ID });
  assert.deepEqual(await pending, { saved: true });
  assert.equal(events[0], "metadata");
  assert.ok(events.indexOf("owner") > events.indexOf("metadata"));
  assert.ok(events.indexOf("seal") > events.indexOf("owner"));
  assert.ok(events.indexOf("invalidate") > events.indexOf("seal"));
});

test("a rotated token is trimmed of paste junk; an interior space is refused in plain words", async () => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const first = await raiseForm(setTokenTool);
  surfaceExchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: { token: "\u200brotated-token\n" } }, { toolId: TOOL_ID });
  assert.deepEqual(await first.pending, { saved: true });
  assert.equal((await resolveCustomCredentialByLabel({ repo, sealer }, { workspaceId: WORKSPACE_ID, label: "name.com" }))!.connection.token, "rotated-token");

  const second = await raiseForm(setTokenTool);
  surfaceExchanges.deliver({ exchangeId: second.exchangeId, principalId: PRINCIPAL_ID, params: { token: "rotated token" } }, { toolId: TOOL_ID });
  const refused = await second.pending as { saved: boolean; message?: string };
  assert.equal(refused.saved, false);
  assert.equal(refused.message, "The token has a space, line break or special character in it — paste it again.");
  assert.equal((await resolveCustomCredentialByLabel({ repo, sealer }, { workspaceId: WORKSPACE_ID, label: "name.com" }))!.connection.token, "rotated-token");
});

test("the durable audit trail records only the model-issued call's key NAMES, never any value — describeInput never carries the label's own value, let alone a token", () => {
  // The exchange DELIVERY (the browser POST carrying the actual token) never reaches
  // `toolExecutor.execute`/`describeInput` at all — `mcp-ui-tool-calls-route.ts`'s own header: "Shape 1
  // never calls `toolExecutor.execute`". The only call `describeInput` ever sees for this tool is the
  // ORIGINAL model-issued one, whose own schema (asserted above) has no token field to begin with.
  assert.equal(describeInput({ input: { label: "name.com" } }, {}), "keys: label");
});

test("a token submitted through the delivery route never enters the durable tool-attempt records", async (t) => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registry = createToolRegistry({});
  for (const registration of credentialSaveFixtureRegistrations({ registrations: buildCustomCredentialsRegistrations(deps, { surfaceExchanges }), adapters: { apiCreate: buildApiCredentialSaveHandlers({ routeDeps: deps, surfaces: { surfaceExchanges } }).create, apiRotate: buildApiCredentialSaveHandlers({ routeDeps: deps, surfaces: { surfaceExchanges } }).rotate } })) registry.register(registration);
  const audit = createInMemoryToolAttemptAuditSink();
  const executor = withToolAttemptAudit({ inner: createToolExecutor({ registry }), sink: audit }, { workspaceId: WORKSPACE_ID, now: () => NOW });
  const emitted: unknown[] = [];
  const pending = executor.execute({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, toolId: TOOL_ID, input: { kind: "api", target: "name.com" } }, { emitSurface: async (surface) => void emitted.push(surface) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1);
  const exchangeId = exchangeIdFromSurface(emitted[0]);
  assert.deepEqual(audit.events.map((event) => event.phase), ["requested"]);

  // Drive the production route over real HTTP: the route mounts through the Jini route table, so there is no handler to capture.
  const server = await startMcpUiToolCallsServer({ t, deps: { scheduler: nodeIntervalScheduler, toolExecutor: executor, surfaceExchanges } });
  const sentinel = "sentinel-rotation-secret-do-not-audit-20260930";
  const { status: statusCode, body: responseBody } = await server.post({ principalId: PRINCIPAL_ID, body: { toolName: TOOL_ID, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, token: sentinel } } });
  assert.equal(statusCode, 202);
  assert.deepEqual(responseBody, { delivered: true });
  const result = await pending;
  assert.equal(result.status, "completed");
  assert.deepEqual(result.output, { saved: true });
  assert.deepEqual(audit.events.map((event) => event.phase), ["requested", "completed"], "delivery must not create another audited invocation");
  assert.equal(audit.events[0]!.detail, "keys: kind, target");
  assert.equal(audit.events[1]!.detail, null);
  assert.ok(!JSON.stringify(audit.events).includes(sentinel), "durable audit records must never contain the token");
  assert.ok(!JSON.stringify(audit.events).includes("name.com"), "durable audit records must never contain the label value");
  const resolved = await resolveCustomCredentialByLabel({ repo, sealer }, { workspaceId: WORKSPACE_ID, label: "name.com" });
  assert.equal(resolved?.connection.token, sentinel, "the delivery must really rotate the saved token");
});

// ---------------------------------------------------------------------------
// 3. Fail-closed with no emitSurface — NO fallback second-call path exists for this tool
// ---------------------------------------------------------------------------

test("with no emitSurface, the call is refused outright with the exact fail-closed message — no exchange, no decrypt, no seal", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.openCalls = 0; // exclude the seed's server-derived token hint from handler activity
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  await assert.rejects(
    () => call(setTokenTool),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(
        err.message,
        "custom_credential_set_token: this execution context has no interactive confirmation channel " +
          "(no emitSurface), so a token cannot be collected here. Nothing was changed."
      );
      return true;
    }
  );
  assert.equal(surfaceExchanges.size(), 0, "no emit seam means no exchange was ever opened");
  assert.equal(sealer.openCalls, 0);
  assert.equal(sealer.sealCalls, 0);
});

// ---------------------------------------------------------------------------
// 4. Authorization and target validation — both checked before any form is raised
// ---------------------------------------------------------------------------

test("a denied principal never even sees the form, and nothing decrypts", async () => {
  const { deps, sealer, authorizeCalls, writeDeps } = fakeRouteDeps({ allow: false });
  await seedNameCom(writeDeps);
  sealer.openCalls = 0; // exclude the seed's server-derived token hint from handler activity
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  await assert.rejects(() => call(setTokenTool), /is not authorized for 'custom-credentials\.write'/);
  assert.equal(surfaceExchanges.size(), 0, "a denied principal must never get a form opened for them");
  assert.equal(sealer.openCalls, 0);
  assert.equal(sealer.sealCalls, 0);
  assert.equal(authorizeCalls[0]?.permission, "custom-credentials.write");
});

test("an unknown label is refused with CustomCredentialNotFoundError-shaped message, before any form is raised", async () => {
  const { deps, sealer } = fakeRouteDeps();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  await assert.rejects(() => call(setTokenTool, { input: { label: "does-not-exist" } }), /no custom credential labeled 'does-not-exist'/);
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(sealer.openCalls, 0);
});

// ---------------------------------------------------------------------------
// 5. The form parks, and a submitted token is genuinely sealed — proving the write, not just the leak
// ---------------------------------------------------------------------------

test("the call stays open after the form is shown, and nothing is sealed while it is pending", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.sealCalls = 0; // ignore the seed's own seal call
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { pending, ui, exchangeId } = await raiseForm(setTokenTool);

  assert.equal(ui.type, "resource");
  assert.equal(ui.resource.mimeType, MCP_UI_MIME_TYPE);
  assert.match(ui.resource.text, /This REPLACES the saved key/);
  assert.match(ui.resource.text, /Replace saved key/);
  assert.equal(surfaceExchanges.size(), 1);
  assert.equal(
    await Promise.race([pending, Promise.resolve("still-waiting" as const)]),
    "still-waiting",
    "the agent's call must not return before the human answers"
  );
  assert.equal(sealer.sealCalls, 0, "the credential must not be re-sealed while the form is only pending");

  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: TOOL_ID });
  await pending;
});

test("submit: a real token is sealed exactly once, the NEW token decrypts correctly, and the SAME call reports {saved:true}", async () => {
  const { deps, sealer, repo, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps, { token: "old-secret-token" });
  sealer.sealCalls = 0; // ignore the seed's own seal call
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { pending, ui, exchangeId, emitted } = await raiseForm(setTokenTool);
  const inputs = [...ui.resource.text.matchAll(/<input\b[^>]*>/g)];
  assert.equal(inputs.length, 1, "rotation presents one token control");
  assert.match(inputs[0]![0], /\btype="password"/, "the token control must be masked");
  const fieldName = inputs[0]![0].match(/\bname="([^"]+)"/)?.[1];
  assert.ok(fieldName, "the token control must have a submission name");
  const delivered = surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { [fieldName]: "brand-new-secret-token" } }, { toolId: TOOL_ID });
  assert.deepEqual(delivered, { ok: true });

  const result = await pending;
  assert.deepEqual(result, { saved: true });
  assert.equal(sealer.sealCalls, 1, "a confirmed submission re-seals exactly once");

  // The SECOND emission is the corrected outcome — see `askThenReport`'s own doc for why a bare
  // "Done." from the form's own script would otherwise be the human's only signal.
  assert.equal(emitted.length, 2, "a successful submission must send a correcting outcome emission");
  const outcome = (emitted[1] as { payload: { resource: UIResource } }).payload.resource;
  assert.match(outcome.resource.text, /saved/i);
  assert.ok(!outcome.resource.text.includes("brand-new-secret-token"), "the outcome surface must never render the token itself");

  const resolved = await resolveCustomCredentialByLabel({ repo, sealer }, { workspaceId: WORKSPACE_ID, label: "name.com" });
  assert.ok(resolved);
  assert.equal(resolved!.connection.token, "brand-new-secret-token", "the NEW token must actually be the one now stored");
});

test("submit: the credential's existing username is preserved across a token-only submission", async () => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps, { token: "old-secret-token", username: "leonaburime@gmail.com" });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { pending, exchangeId } = await raiseForm(setTokenTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "brand-new-secret-token" } }, { toolId: TOOL_ID });
  await pending;

  const resolved = await resolveCustomCredentialByLabel({ repo, sealer }, { workspaceId: WORKSPACE_ID, label: "name.com" });
  assert.ok(resolved);
  assert.equal(resolved!.connection.token, "brand-new-secret-token");
  assert.equal(resolved!.connection.username, "leonaburime@gmail.com", "a token-only submission must never clear the existing username");
});

test("submit: a username changed OUT-OF-BAND while the form was open survives a token-only submission (must not be overwritten by the value captured at form-open time)", async () => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps, { token: "old-secret-token", username: "stale-username@example.com" });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildRegistrations(deps, surfaceExchanges);
  const setTokenTool = tool(registrations, TOOL_ID);
  const setUsernameTool = tool(registrations, "custom_credential_set_username");

  const { pending, exchangeId } = await raiseForm(setTokenTool);

  // Simulates a concurrent agent (or the owner, in another tab) fixing the username while this
  // form is still open and unanswered — the exact race `custom_credential_set_username` exists for.
  await call(setUsernameTool, { input: { label: "name.com", username: "fresh-username@example.com" } });

  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "brand-new-secret-token" } }, { toolId: TOOL_ID });
  await pending;

  const resolved = await resolveCustomCredentialByLabel({ repo, sealer }, { workspaceId: WORKSPACE_ID, label: "name.com" });
  assert.ok(resolved);
  assert.equal(resolved!.connection.token, "brand-new-secret-token");
  assert.equal(
    resolved!.connection.username,
    "fresh-username@example.com",
    "the username changed while the form was open must survive — not be overwritten by the value captured at form-open time"
  );
});

test("submit: a whitespace-only token is refused as invalid, and nothing is written or re-sealed", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { pending, exchangeId, emitted } = await raiseForm(setTokenTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "   " } }, { toolId: TOOL_ID });

  const result = await pending;
  assert.deepEqual(result, { saved: false, reason: "invalid", message: "Enter a token. Spaces alone are not a token." });
  assert.equal(sealer.sealCalls, 0, "a blank submission must never re-seal anything");
  assert.equal(emitted.length, 2, "an invalid submission still sends a correcting outcome emission");
});

test("submit: an exactly empty token keeps the stored token without re-sealing", async () => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  const seeded = await seedNameCom(writeDeps);
  const before = await repo.findById({ workspaceId: WORKSPACE_ID, id: seeded.id });
  assert.ok(before);
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { pending, exchangeId } = await raiseForm(setTokenTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "" } }, { toolId: TOOL_ID });

  assert.deepEqual(await pending, { saved: true });
  assert.equal(sealer.sealCalls, 0, "keeping the token must not re-seal it");
  const after = await repo.findById({ workspaceId: WORKSPACE_ID, id: seeded.id });
  assert.ok(after);
  assert.deepEqual(after.sealed, before.sealed, "an empty update must preserve the ciphertext byte-for-byte");
});

test("cancel: a dismissed form saves nothing, never seals, and sends no outcome emission", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const { pending, exchangeId, emitted } = await raiseForm(setTokenTool);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: TOOL_ID });

  const result = await pending;
  assert.deepEqual(result, { saved: false, reason: "cancelled" });
  assert.equal(sealer.sealCalls, 0);
  assert.equal(emitted.length, 1, "a cancel must not send a second, corrected outcome — the form's own script already reports the dismissal");
});

test("an unanswered form expires and reports {saved:false, reason:'expired'} — never seals", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 1 });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);

  const result = await call(setTokenTool, { emitSurface: async () => undefined });

  assert.deepEqual(result, { saved: false, reason: "expired" });
  assert.equal(sealer.sealCalls, 0);
});

test("a cancelled run abandons the form and reports {saved:false, reason:'abandoned'} — never seals", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);
  const controller = new AbortController();

  const pending = call(setTokenTool, { emitSurface: async () => undefined, signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(surfaceExchanges.size(), 1);

  controller.abort();

  const result = await pending;
  assert.deepEqual(result, { saved: false, reason: "abandoned" });
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(sealer.sealCalls, 0);
});

// A run already cancelled before the dialog would open: without the pre-dialog abort check the form
// opens after the abort (whose listener then never fires) and the call waits out the whole expiry.
// The short TTL makes that regression an 'expired' result instead of a hang.
test("a run cancelled before the form opens returns {saved:false, reason:'abandoned'} at once — no form is emitted, nothing seals", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.sealCalls = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 50 });
  const setTokenTool = tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID);
  const controller = new AbortController();
  controller.abort();
  const emitted: unknown[] = [];

  const result = await call(setTokenTool, { emitSurface: async (surface) => void emitted.push(surface), signal: controller.signal });

  assert.deepEqual(result, { saved: false, reason: "abandoned" });
  assert.equal(emitted.length, 0);
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(sealer.sealCalls, 0);
});

test("token rotation preserves a saved metadata username", async () => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  const seeded = await seedNameCom(writeDeps, { token: "old-secret-token", username: "sealed-user@example.com" });
  const row = await repo.findById({ workspaceId: WORKSPACE_ID, id: seeded.id });
  assert.ok(row);
  // The vault stores the saved username in metadata; rotation must keep it without opening.
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { pending, exchangeId } = await raiseForm(tool(buildRegistrations(deps, surfaceExchanges), TOOL_ID));
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "rotated-secret-token" } }, { toolId: TOOL_ID });
  await pending;
  const resolved = await resolveCustomCredentialByLabel({ repo, sealer }, { workspaceId: WORKSPACE_ID, label: "name.com" });
  assert.deepEqual(resolved?.connection, { token: "rotated-secret-token", username: "sealed-user@example.com" });
});

// Delivery and abort can occur in the same emission turn; the engine must classify abort first.
test("token rotation: abort wins over a buffered submit without re-sealing", async () => {
  const { deps, sealer, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  sealer.sealCalls = 0;
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registration = tool(buildRegistrations(deps, store), TOOL_ID);
  const controller = new AbortController();
  const result = await call(registration, { signal: controller.signal, emitSurface: async surface => {
    const exchangeId = exchangeIdFromSurface(surface);
    const resource = (surface.payload as { resource: UIResource }).resource.resource;
    assert.equal(resource.uri, `ui://tovu/secret-card/${TOOL_ID}/${exchangeId}`);
    const control = resource.text.match(/<input\b[^>]*name="token"[^>]*>/)?.[0];
    assert.ok(control);
    assert.equal(/\bvalue=/.test(control), false, "the stored token is never prefilled");
    assert.deepEqual(store.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: "buffered-rotation-canary" } }, { toolId: TOOL_ID }), { ok: true });
    controller.abort();
  } });
  assert.deepEqual(result, { saved: false, reason: "abandoned" });
  assert.equal(sealer.sealCalls, 0);
  assert.equal(store.size(), 0);
});


test("token rotation aborted during its fresh username read keeps the existing credential untouched", async () => {
  const { deps, repo, sealer, writeDeps } = fakeRouteDeps();
  const seeded = await seedNameCom(writeDeps, { token: "old-private-token", username: "keep-user" });
  const controller = new AbortController();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const emitted: unknown[] = [];
  const pending = call(tool(buildRegistrations(deps, exchanges), TOOL_ID), { signal: controller.signal,
    emitSurface: async surface => void emitted.push(surface) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(emitted.length, 1);
  const read = repo.findById.bind(repo);
  const before = await read({ workspaceId: WORKSPACE_ID, id: seeded.id });
  repo.findById = async input => {
    const row = await read(input);
    controller.abort();
    return row;
  };
  sealer.sealCalls = 0;
  assert.deepEqual(exchanges.deliver({ exchangeId: exchangeIdFromSurface(emitted[0]), principalId: PRINCIPAL_ID,
    params: { token: "new-private-token" } }, { toolId: TOOL_ID }), { ok: true });
  assert.deepEqual(await pending, { saved: false, reason: "abandoned" });
  assert.equal(sealer.sealCalls, 0);
  assert.deepEqual(await read({ workspaceId: WORKSPACE_ID, id: seeded.id }), before);
  assert.equal(exchanges.size(), 0);
});


test("the API rotation adapter itself rejects token fields before opening a form", async () => {
  const { deps, sealer, authorizeCalls } = fakeRouteDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const rotate = buildApiCredentialSaveHandlers({ routeDeps: deps, surfaces: { surfaceExchanges: exchanges } }).rotate;
  await assert.rejects(rotate({ executionId: "reject-secret-input", principal: { id: PRINCIPAL_ID }, run: { id: "run" },
    input: { label: "name.com", token: "must-not-be-read" }, signal: new AbortController().signal }),
    /accepts only 'label'.*unexpected field\(s\): token/);
  assert.deepEqual(authorizeCalls, []);
  assert.equal(sealer.openCalls, 0);
  assert.equal(sealer.sealCalls, 0);
  assert.equal(exchanges.size(), 0);
});

test('API key rotation uses declared plugin copy while retaining the rotation field and save owner', async () => {
  const { deps, writeDeps } = fakeRouteDeps();
  await seedNameCom(writeDeps);
  const [existing] = await deps.customCredentialSetRepo.listByWorkspace({ workspaceId: WORKSPACE_ID });
  const pluginDeps = { ...deps, loadPluginCredentialCards: async () => [{ providerId: 'example', label: existing!.label, category: 'general', baseUrl: 'https://api.example.com', title: 'Connect Example account', intro: 'Update your account access.', keyHint: 'Use the required account permissions.', saveKind: 'api' as const }] };
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const setTokenTool = tool(buildRegistrations(pluginDeps, surfaceExchanges), TOOL_ID);
  const { pending, exchangeId, ui } = await raiseForm(setTokenTool);
  assert.match(ui.resource.text, /Connect Example account/);
  assert.match(ui.resource.text, /Use the required account permissions/);
  surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { token: 'new-account-token' } }, { toolId: TOOL_ID });
  assert.deepEqual(await pending, { saved: true });
});
