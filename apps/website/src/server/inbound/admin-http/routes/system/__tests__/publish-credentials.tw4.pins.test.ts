import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminDiagnostics, assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { InMemoryVendorCredentialSetRepo } from "#src/features/vendor-credentials/repo.memory";
import { createPublishCredential, describeCredential, resolveForPublish } from "#src/features/deployments/publish-credentials/store";
import { InMemoryPublishCredentialVerificationCache } from "@jini-ai/devops/deploy/site/static-publish/verify";
import type { DeployTargetRegistry, LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import { registerAdminPublishCredentialsRoutes, type AdminPublishCredentialsDeps } from "#src/server/runtime/composition/modules/system-credentials";

const path = "/api/admin/v1/workspaces/:workspaceId/system/publish/credentials/:id";
async function fixture({ accountLabel }: { accountLabel?: string } = {}, { incidents = createRouteIncidentReporter() }: { incidents?: ReturnType<typeof createRouteIncidentReporter> } = {}) {
  const routeErrors = incidents.errors;
  const keyring = new InMemoryKeyring();
  const repo = new InMemoryVendorCredentialSetRepo({});
  const sealer = new AesGcmSecretSealer({ keyring });
  const cache = new InMemoryPublishCredentialVerificationCache();
  let probes = 0, id = 0, allowed = true;
  const target: LoadedDeployTarget = { pluginId: "pin", descriptor: { id: "fixture", label: "Fixture", module: "fixture.mjs", configFields: [],
    credential: { vendorId: "fixture", tokenField: "token", fields: [{ name: "token", label: "Token", required: true, secret: true }] } },
    module: { create: () => { throw new Error("no publish in route pins"); }, verifyCredential: async () => { probes++; return { ok: true, accountLabel }; } } };
  const registry: DeployTargetRegistry = { get: name => name === "fixture" ? target : undefined, list: () => [target], refusals: [] };
  const clock = { nowMs: () => 0, nowIso: () => "2026-10-20T00:00:00.000Z" };
  const writeDeps = { repo, sealer, keyring, clock, idGen: { newId: () => `credential-${++id}` }, loadDeployTargets: async () => registry };
  const saved = await createPublishCredential(writeDeps, { workspaceId: "ws", label: "Original", connection: { providerId: "fixture", token: ["fixture", "original"].join("-") } });
  const ports = { observability: createNoopObservabilityPort({}), workspaceId: "ws", authorize: async () => ({ allowed, reason: "pin" }), clock, idGen: writeDeps.idGen,
    vendorCredentialSetRepo: repo, siteAssistantSecretSealer: sealer, siteAssistantSecretKeyring: keyring,
    publishExecutionMode: "hosted-api-only", publishCredentialVerificationCache: cache, loadDeployTargets: writeDeps.loadDeployTargets,
  } satisfies Omit<AdminPublishCredentialsDeps, "contentKernel">;
  const app = express();
  // PUT never uses contentKernel; the fake provider performs no outbound request/observability work.
  registerAdminPublishCredentialsRoutes({ errors: routeErrors, app, deps: ports as AdminPublishCredentialsDeps });
  return { saved, cache, repo, ports, probes: () => probes, deny: () => { allowed = false; },
    async call(method: "get" | "post" | "delete", routePath: string, { params = { workspaceId: "ws" }, body }: { params?: Record<string, string>; body?: unknown } = {}) {
      const { res, capture } = createCapturingResponse(); res.locals.principal = { id: "owner" };
      res.end = (() => res) as typeof res.end;
      await extractRouteHandler(app, method, routePath)({ params, body }, res);
      return capture;
    },
    summary: () => describeCredential(writeDeps, { workspaceId: "ws", id: saved.id }),
    stored: () => repo.findById({ workspaceId: "ws", id: saved.id }),
    resolve: () => resolveForPublish(writeDeps, { workspaceId: "ws", id: saved.id }),
    async put({ body, workspaceId = "ws", credentialId = saved.id }: { body?: unknown; workspaceId?: string; credentialId?: string }, _options = {}) {
      const { res, capture } = createCapturingResponse(); res.locals.principal = { id: "owner" };
      await extractRouteHandler(app, "put", path)({ params: { workspaceId, id: credentialId }, body }, res);
      return capture;
    },
  };
}

test("publish update omits undefined fields, preserves false/empty values and verifies only a supplied connection", async () => {
  const f = await fixture();
  for (const body of [undefined, null, {}, { label: undefined, connection: undefined, isDefault: undefined, worksFor: undefined }]) {
    const response = await f.put({ body }); assert.equal(response.statusCode, 200);
    assert.equal(Object.hasOwn(response.jsonBody as object, "verification"), false);
    assert.equal((await f.resolve())?.label, "Original");
  }
  assert.equal((await f.put({ body: { label: "Renamed", isDefault: false, worksFor: [] } })).statusCode, 200);
  const renamed = await f.summary(); assert.equal(renamed?.label, "Renamed"); assert.equal((await f.stored())?.isDefault, true); assert.deepEqual(renamed?.worksFor, []);
  assert.equal(await f.resolve(), null);
  assert.equal(f.probes(), 0);
  await f.put({ body: { worksFor: ["fixture"] } });
  const changed = await f.put({ body: { connection: { providerId: "fixture", token: ["fixture", "replacement"].join("-") } } });
  assert.equal(changed.statusCode, 200); assert.equal(f.probes(), 1);
  assert.equal((changed.jsonBody as { verification: { status: string } }).verification.status, "valid");
  assert.equal((await f.resolve())?.connection.token, ["fixture", "replacement"].join("-"));
});

test("publish update passes explicit invalid values to store validation and keeps missing-row and auth refusals", async () => {
  for (const body of [{ label: null }, { connection: null }, { isDefault: null }, { worksFor: null }, { label: "" }]) {
    const f = await fixture(); assert.equal((await f.put({ body })).statusCode, 400); assert.equal(f.probes(), 0);
  }
  const f = await fixture();
  assert.equal((await f.put({ body: {}, workspaceId: "other" })).statusCode, 404);
  assert.equal((await f.put({ body: {}, credentialId: "missing" })).statusCode, 404);
  f.deny(); assert.equal((await f.put({ body: {} })).statusCode, 403);
});

test("publish update invalidates cached compatibility only when worksFor changes eligibility", async () => {
  const f = await fixture();
  const key = { workspaceId: "ws", target: "fixture", basis: { id: f.saved.id, revision: 1 } };
  const result = { status: "valid" as const, message: "cached", checkedAt: "2026-10-20T00:00:00.000Z" };
  f.cache.set(key, result);
  await f.put({ body: { label: "Rename" } }); assertAdminResponse({ actual: f.cache.get(key), expected: result });
  await f.put({ body: { worksFor: [] } }); assert.equal(f.cache.get(key), undefined);
});


test("account-label healing failure after the row committed still reports the key as saved and logs the error class only (B231, 12fa4b0ea)", async t => {
  const f = await fixture({ accountLabel: "fixture-account" });
  const failure = new Error("provider token=private-token; email=private@example.test");
  // Jini 0.7.5 heals the label with a revision-checked write (`healAccountLabel` → updateAccountLabelIfRevision).
  t.mock.method(f.repo, "updateAccountLabelIfRevision", async () => { throw failure; });
  const warned = t.mock.method(console, "warn", () => {});
  const errored = t.mock.method(console, "error", () => {});
  const token = ["fixture", "saved-before-heal"].join("-");
  const response = await f.put({ body: { connection: { providerId: "fixture", token } } });
  assert.ok(response.statusCode >= 200 && response.statusCode < 300, `committed key reported as ${response.statusCode}`);
  assert.equal((await f.resolve())?.connection.token, token);
  assert.deepEqual(warned.mock.calls.map(c => c.arguments), [["[publish-credentials] account-label heal skipped for 'credential-1': Error"]]);
  assert.equal(errored.mock.callCount(), 0);
  assert.equal(JSON.stringify([...warned.mock.calls, ...errored.mock.calls].map(c => c.arguments)).includes("private-token"), false);
});

const collection = "/api/admin/v1/workspaces/:workspaceId/system/publish/credentials";

test("publish list and delete map an unexpected store failure to a fixed 500 that logs a redacted diagnostic", async t => {
  const incidents = createRouteIncidentReporter();
  const logged = t.mock.method(console, "error", () => {});
  const f = await fixture({}, { incidents });
  const fault = async () => { throw new Error("vault unreachable at /private/vault.db"); };
  t.mock.method(f.repo.vault, "list", fault);
  assertAdminResponse({ actual: await f.call("get", collection), expected: { statusCode: 500, jsonBody: { error: "internal error", code: "INTERNAL_ERROR" } } }, { failure: {"message":"The system setting operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"system setting operation"} });
  assertAdminResponse({ actual: await f.call("delete", path, { params: { workspaceId: "ws", id: f.saved.id } }), expected: { statusCode: 500, jsonBody: { error: "internal error", code: "INTERNAL_ERROR" } } }, { failure: {"message":"The system setting operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"system setting operation"} });
  // Jini 0.7.5's list route answers its failure through the mount's `failure` port, which Tovu binds to the
  // site reporter like the delete spec route; no legacy console sink remains. Each failure is recorded exactly once.
  assertAdminDiagnostics({ calls: logged.mock.calls.map(c => c.arguments), operation: "[routes/system/publish-credentials]", diagnostics: [] });
  assertIncidentDiagnostics({ incidents, step: "routes/system/publish-credentials", diagnostics: [/vault unreachable at \/private\/vault.db/, /vault unreachable at \/private\/vault.db/] });
});

test("publish list still answers when the after-response account-label heal cannot load deploy targets", async t => {
  const f = await fixture();
  const logged = t.mock.method(console, "error", () => {});
  let loads = 0;
  const loadFailure = new Error("deploy target plugins unavailable");
  // The list reads targets through the read ports bound at registration; only the heal that runs
  // after the response re-reads `deps.loadDeployTargets`, so this failure can reach the heal alone.
  f.ports.loadDeployTargets = async () => { loads++; throw loadFailure; };
  const listed = await f.call("get", collection);
  assert.equal(listed.statusCode, 200);
  assert.deepEqual((listed.jsonBody as { credentials: Array<{ id: string }> }).credentials.map(c => c.id), [f.saved.id]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loads, 1);
  assert.deepEqual(logged.mock.calls.map(c => c.arguments), [["[publish-credentials] account-label heal skipped: deploy targets could not be loaded", loadFailure]]);
});

test("publish list logs a failed after-response account-label heal through the route's bound reporter — the heal is verifyAfterSave verbatim, so a failed label write is logged by class only (B231, 12fa4b0ea)", async t => {
  const f = await fixture({ accountLabel: "fixture-account" });
  const logged = t.mock.method(console, "warn", () => {});
  // The fixture target does not declare `yieldsAccountLabel`; re-serve it with the flag so the
  // saved row (label still null) becomes a heal candidate, then make persisting the label fail.
  const base = await f.ports.loadDeployTargets();
  const fixtureTarget = base.list()[0]!;
  const yielding: LoadedDeployTarget = { ...fixtureTarget, descriptor: { ...fixtureTarget.descriptor, credential: { ...fixtureTarget.descriptor.credential!, yieldsAccountLabel: true } } };
  f.ports.loadDeployTargets = async () => ({ get: name => name === "fixture" ? yielding : undefined, list: () => [yielding], refusals: [] });
  const failure = new Error("vault locked");
  // Jini 0.7.5 heals the label with a revision-checked write (`healAccountLabel` → updateAccountLabelIfRevision).
  t.mock.method(f.repo, "updateAccountLabelIfRevision", async () => { throw failure; });
  const listed = await f.call("get", collection);
  assert.equal(listed.statusCode, 200);
  for (let i = 0; i < 20 && logged.mock.callCount() === 0; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(logged.mock.calls.map(c => c.arguments), [[`[publish-credentials] account-label heal skipped for '${f.saved.id}': Error`]]);
});

test("publish create reports no verification when the new row vanished before it could be verified", async t => {
  const f = await fixture();
  // The save's compatibility invalidation runs between the write and its verification; from that
  // point on, simulate a concurrent delete by making the vault inventory come back empty.
  t.mock.method(f.cache, "delete", () => { t.mock.method(f.repo.vault, "list", async () => []); });
  const created = await f.call("post", collection, { body: { label: "Second", worksFor: ["fixture"], connection: { providerId: "fixture", token: ["fixture", "second"].join("-") } } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.jsonBody));
  assert.equal(Object.hasOwn(created.jsonBody as object, "verification"), false);
  assert.equal((created.jsonBody as { credential: { label: string } }).credential.label, "Second");
  assert.equal(f.probes(), 0);
});
