import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "../../webhooks/keyring.env.js";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import { InMemoryCustomCredentialSetRepo } from "../repo.memory.js";
import { createCustomCredential, CustomCredentialNotFoundError, CustomCredentialValidationError, type CustomCredentialWriteDeps } from "../store.js";
import {
  makeCredentialedRequest,
  probeCredentialConnection,
  resolveRequestTarget,
  verifyCustomCredential,
  type CredentialedRequestDeps,
} from "../credentialed-request.js";
import { InMemoryCredentialedRequestAuditLog } from "./credentialed-request-audit.support.js";
import { CredentialedRequestTransportError, CredentialedRequestValidationError } from "@jini-ai/integrations/credentialed-http";
import { bindCredentialedRequestPort } from "@jini-ai/integrations/custom-credentials/credential-ports";
import { EgressRefusedError, type HttpClientPort, type HttpRequest, type HttpResponse } from "../../../platform/http/index.js";

/**
 * @file EXTRACT-S8 C2 part 1: the core `CredentialedRequestPort` as Tovu binds it (`credential-ports.ts`;
 * the `SourceControlWritePort` half lives in `source-control/__tests__/write-port.unit.test.ts`). Real binding over
 * the real request adapter, store, sealer; only the network is a fake.
 */

const WORKSPACE = "ws-c2p1";
const NOW = "2026-11-09T00:00:00.000Z";

class TrackingSealer implements SecretSealerPort {
  openCalls = 0;
  constructor(private readonly inner: SecretSealerPort) {}
  seal(input: Parameters<SecretSealerPort["seal"]>[0]): ReturnType<SecretSealerPort["seal"]> { return this.inner.seal(input); }
  open(input: Parameters<SecretSealerPort["open"]>[0], optional: Parameters<SecretSealerPort["open"]>[1] = {}): ReturnType<SecretSealerPort["open"]> {
    this.openCalls += 1;
    return this.inner.open(input, optional);
  }
}

class ScriptedHttpClient implements HttpClientPort {
  readonly calls: HttpRequest[] = [];
  constructor(private readonly next: HttpResponse | Error = { status: 200, headers: {}, bodyText: "ok" }) {}
  async send(request: HttpRequest): Promise<HttpResponse> {
    this.calls.push(request);
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }
}

async function seeded(httpClient: HttpClientPort) {
  const keyring = new InMemoryKeyring();
  const sealer = new TrackingSealer(new AesGcmSecretSealer({ keyring }));
  const repo = new InMemoryCustomCredentialSetRepo();
  let n = 0;
  const writeDeps: CustomCredentialWriteDeps = { repo, sealer, keyring, clock: { nowMs: () => Date.parse(NOW) }, idGen: { newId: () => { n += 1; return `c2p1-${n}`; } } };
  await createCustomCredential(writeDeps, { workspaceId: WORKSPACE, label: "api", category: "ops", baseUrl: "https://api.example.test", connection: { token: "c2p1-secret-token" } });
  sealer.openCalls = 0;
  const audit = new InMemoryCredentialedRequestAuditLog();
  const deps: CredentialedRequestDeps = { repo, sealer, httpClient, clock: writeDeps.clock, audit, loadAuthSchemes: async () => [] };
  return { deps, sealer, audit, port: bindCredentialedRequestPort({ deps, operations: { makeCredentialedRequest, resolveRequestTarget, verifyCustomCredential, probeCredentialConnection }, EgressRefusedError }) };
}

const REQUEST = { workspaceId: WORKSPACE, label: "api", method: "POST", url: "https://api.example.test/items" } as const;

test("classifyError: egress refusal keeps identity, exposes only the caller-safe form, and keeps the address in the audit", async () => {
  const refusal = new EgressRefusedError({ message: "refused internal.example.test -> 10.0.4.7" }, { callerSafeMessage: "refused internal.example.test" });
  const { port, audit } = await seeded(new ScriptedHttpClient(refusal));
  const thrown = await port.request(REQUEST).then(() => assert.fail("expected refusal"), (error: unknown) => error);
  assert.equal(thrown, refusal);
  const classified = port.classifyError({ error: thrown });
  assert.equal(classified.category, "egress-refused");
  assert.equal(classified.error, refusal);
  if (classified.category !== "egress-refused") return;
  assert.equal(classified.callerSafeMessage, "refused internal.example.test");
  assert.ok(classified.callerSafeError instanceof EgressRefusedError);
  assert.equal(classified.callerSafeError.message, "refused internal.example.test");
  assert.equal((classified.callerSafeError as EgressRefusedError).callerSafeMessage, "refused internal.example.test");
  assert.doesNotMatch(classified.callerSafeError.message, /10\.0\.4\.7/);
  assert.deepEqual(Object.keys(classified).sort(), ["callerSafeError", "callerSafeMessage", "category", "error"]);
  assert.match(audit.entries[0]?.egressRefusal ?? "", /10\.0\.4\.7/);
});

test("classifyError: validation, not-found, transport and unknown keep identity and expose only safe fields", async () => {
  const { port } = await seeded(new ScriptedHttpClient(new Error("connect ECONNREFUSED 10.0.0.9:443")));

  const offHost = await port.request({ ...REQUEST, url: "https://other.example.test/" }).then(() => assert.fail("expected"), (e: unknown) => e);
  assert.ok(offHost instanceof CredentialedRequestValidationError);
  const validation = port.classifyError({ error: offHost });
  assert.deepEqual(validation, { category: "validation", error: offHost, callerSafeMessage: offHost.message });
  assert.match(offHost.message, /add it to this credential in the Access Tokens form first/);

  const missing = await port.resolveTarget({ workspaceId: WORKSPACE, label: "nope", url: "https://api.example.test/" }).then(() => assert.fail("expected"), (e: unknown) => e);
  assert.ok(missing instanceof CustomCredentialNotFoundError);
  assert.deepEqual(port.classifyError({ error: missing }), { category: "not-found", error: missing, callerSafeMessage: missing.message });

  const transport = await port.request(REQUEST).then(() => assert.fail("expected"), (e: unknown) => e);
  assert.ok(transport instanceof CredentialedRequestTransportError);
  assert.deepEqual(port.classifyError({ error: transport }), { category: "transport", error: transport });

  const odd = { not: "an error" };
  assert.deepEqual(port.classifyError({ error: odd }), { category: "unknown", error: odd });
  assert.equal(port.classifyError({ error: odd }).error, odd);
});

test("request forwards headers/body and the adapter's bounds exactly like the direct adapter call", async () => {
  const viaPort = new ScriptedHttpClient();
  const direct = new ScriptedHttpClient();
  const a = await seeded(viaPort);
  const b = await seeded(direct);
  const optional = { headers: { "X-Trace": "c2p1" }, body: JSON.stringify({ name: "x" }) };
  const portResult = await a.port.request(REQUEST, optional);
  const directResult = await makeCredentialedRequest(b.deps, { ...REQUEST, ...optional });
  assert.deepEqual(portResult, directResult);
  assert.deepEqual(viaPort.calls, direct.calls);
  assert.equal(viaPort.calls[0]?.headers?.["X-Trace"], "c2p1");
  assert.equal(viaPort.calls[0]?.timeoutMs, 10_000);
  assert.equal(viaPort.calls[0]?.body, "{\"name\":\"x\"}");

  const tooBig = await a.port.request(REQUEST, { body: "x".repeat(1_000_001) }).then(() => assert.fail("expected"), (e: unknown) => e);
  assert.equal(a.port.classifyError({ error: tooBig }).category, "validation");
  assert.equal(viaPort.calls.length, 1);
});

test("verify and probe keep their tri-state results and diagnostics", async () => {
  // Jini confirms a 2xx with an anonymous GET that must be refused; script that refusal second.
  const confirmed = [{ status: 200, headers: {}, bodyText: "" }, { status: 401, headers: {}, bodyText: "" }];
  const validClient: HttpClientPort & { calls: HttpRequest[] } = { calls: [], async send(request) { this.calls.push(request); return confirmed[this.calls.length - 1]!; } };
  const valid = await seeded(validClient);
  assert.equal((await valid.port.verify({ workspaceId: WORKSPACE, label: "api" })).status, "valid");
  assert.equal(validClient.calls.length, 2);
  assert.deepEqual(validClient.calls[1]?.headers, {});
  const invalid = await seeded(new ScriptedHttpClient({ status: 401, headers: {}, bodyText: "" }));
  const rejected = await invalid.port.verify({ workspaceId: WORKSPACE, label: "api" });
  assert.equal(rejected.status, "invalid");
  assert.deepEqual(rejected.authDiagnostic, { schemeSent: "Bearer", usernameStored: false });
  const down = await seeded(new ScriptedHttpClient(new Error("socket hang up")));
  assert.equal((await down.port.verify({ workspaceId: WORKSPACE, label: "api" })).status, "unreachable");

  const connection = { token: "probe-token" };
  for (const [response, expected] of [[{ status: 204, headers: {}, bodyText: "" }, "ok"], [{ status: 403, headers: {}, bodyText: "" }, "refused"], [new Error("down"), "unavailable"]] as const) {
    const client = new ScriptedHttpClient(response);
    const { port } = await seeded(client);
    assert.equal(await port.probe({ connection, url: "https://api.example.test/me", schemes: [] }), expected);
    assert.equal(client.calls[0]?.method, "GET");
    assert.equal(client.calls[0]?.body, undefined);
  }
});

test("resolveTarget validates the target without decrypting; request decrypts exactly once", async () => {
  const client = new ScriptedHttpClient();
  const { port, sealer } = await seeded(client);
  const target = await port.resolveTarget({ workspaceId: WORKSPACE, label: "api", url: "https://api.example.test/items/1" });
  assert.equal(target.url.href, "https://api.example.test/items/1");
  assert.equal(sealer.openCalls, 0);
  await assert.rejects(port.resolveTarget({ workspaceId: WORKSPACE, label: "api", url: "https://other.example.test/" }), CredentialedRequestValidationError);
  assert.equal(sealer.openCalls, 0);
  assert.equal(client.calls.length, 0);
  await port.request({ ...REQUEST, method: "DELETE", url: target.url.href });
  assert.equal(sealer.openCalls, 1);
});
