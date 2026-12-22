import { knownPeerActionRefusal } from "@jini-ai/cms/admin-http/routes/publish-content/peer-transport";
import assert from "node:assert/strict";
import test from "node:test";

import { PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION } from "@jini-ai/cms/publish/transfer";
import { CONTENT_HASH_VERSION } from "@jini-ai/cms/publish/content/content-hash";
import { PublishContentPeerTransportError } from "@jini-ai/cms/publish/content/peer-transport-error";
import { PublishContentPeerCredentialMissingError, PublishContentPeerNotFoundError, PublishContentPeerSecretStoreUnconfiguredError, PublishContentPeerValidationError } from "@jini-ai/cms/publish/content/peers";
import { InMemoryPublishContentPeerRepo } from "#src/features/publish-content/peers";
import { PUBLISH_FROM_LIVE_SITE_ERROR } from "@jini-ai/cms/publish/content/live-site-policy";
import { PublishTrustHandshakeError } from "@jini-ai/cms/publish/trust/handshake-error";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import type { HttpClientPort } from "#src/platform/http/index";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";

import { registerPublishContentPeerTransportRoutes } from "../../../../../runtime/composition/modules/publish-content-transport.js";
import { registerPublishContentPeerRoutes } from "#src/server/runtime/composition/modules/publish-content-transport";
import { BASE, FailingPeerRepo, recordingAuthorize, routeApp, routeDeps } from "./route-fixture.js";

/**
 * @file Pins every branch of `peer-transport.ts` the scope/live-site/peers suites do not already
 * reach: each typed error's HTTP arm on every route, the generic 500, the api-key refusal of
 * overwrite ticks on both routes that take them, and a bodyless request.
 */

const PEER = `${BASE}/peers/peer-1`;
const SEND_BODIES: Record<string, Record<string, unknown>> = {
  "push/plan": {},
  "push/confirm": { planId: "plan-1", planHash: "hash-1" },
  "push/execute": { bundleId: "bundle-1", confirmationToken: "token-1" },
  pull: {},
};

const FAILURE_COPY: Record<string, { message: string; action: string; step: string }> = {
  "push/plan": { message: "Publishing preparation could not be completed.", action: "Check publishing history before preparing another push. Copy details and report this problem.", step: "Prepare publishing push" },
  "push/confirm": { message: "The publishing confirmation could not be completed.", action: "Check publishing history before confirming again. Copy details and report this problem.", step: "Confirm publishing push" },
  "push/execute": { message: "The publishing push result could not be confirmed.", action: "Content may already have changed. Check publishing and import history before repeating the push. Copy details and report this problem.", step: "Execute publishing push" },
  pull: { message: "The publishing destination pull could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "publishing destination pull" },
};

const TYPED_ERRORS: ReadonlyArray<[Error, number, string, string]> = [
  [new PublishContentPeerNotFoundError({ message: "peer 'peer-1' was not found" }), 404, "PEER_NOT_FOUND", "peer 'peer-1' was not found"],
  [new PublishTrustHandshakeError({ message: "live.example does not accept publishes from this computer yet", failure: "not-connected" }), 502, "PUBLISH_TRUST_HANDSHAKE_FAILED", "Could not confirm publishing access with the destination. Check the connection on both sites."],
  [new PublishContentPeerCredentialMissingError({ message: "peer 'peer-1' has no saved credential" }), 409, "PEER_CREDENTIAL_MISSING", "peer 'peer-1' has no saved credential"],
  [new PublishContentPeerSecretStoreUnconfiguredError({ message: "peer 'Live' credential could not be opened" }), 503, "SECRET_STORE_UNCONFIGURED", "Set up or restore the site key before reconnecting the destination."],
  [new PublishContentPeerTransportError({ message: "peer answered 401", code: "PEER_REJECTED", redact: ({ text }) => ({ text }) }, { peerStatus: 401 }), 502, "PEER_REJECTED", "Could not complete the request to the destination. Check the destination and connection."],
];

for (const [route, body] of Object.entries(SEND_BODIES)) {
  for (const [error, status, code, message] of TYPED_ERRORS) {
    test(`${route} maps ${error.name} to ${status} ${code} with its public message`, async () => {
      const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: new FailingPeerRepo(error) }));
      assert.deepEqual(await dispatchJsonRequest(app, "POST", `${PEER}/${route}`, body), {
        status, body: { error: route === "pull" && status >= 500 ? `${message} (error ERR-7E57-0000-0000-0000)` : message, code },
      });
    });
  }

  test(`${route} answers an untyped or unmapped error with the fixed 500`, async () => {
    for (const error of [new Error("ECONNRESET 10.0.0.5"), new PublishContentPeerValidationError({ message: "label is required" })]) {
      const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: new FailingPeerRepo(error) }));
      const response = await dispatchJsonRequest(app, "POST", `${PEER}/${route}`, body);
      assert.equal(response.status, 500);
      const failureBody = response.body as any;
      const copy = FAILURE_COPY[route];
      assert.equal(failureBody.code, "INTERNAL_ERROR");
      assert.equal(failureBody.error, `${copy.message} ${copy.action} (error ${failureBody.errorId})`);
      assert.deepEqual({ message: failureBody.details.failure.message, action: failureBody.details.failure.action, step: failureBody.details.failure.step }, copy);
      assert.equal(failureBody.details.failure.errorId, failureBody.errorId);
      assert.equal(failureBody.details.failure.cause, "The error ID identifies the server report.");
      assert.equal(JSON.stringify(failureBody).includes(error.message), false);
    }
  });

  test(`${route} asks only publish_content.apply, and a denial is the standard 403`, async () => {
    const authorize = recordingAuthorize(false);
    const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ authorize }));
    const result = await dispatchJsonRequest(app, "POST", `${PEER}/${route}`, body);
    assert.deepEqual(result, {
      status: 403,
      body: { error: "principal 'owner' is not authorized for 'publish_content.apply' (fixture)", code: "FORBIDDEN", details: { permission: "publish_content.apply", reason: "fixture" } },
    });
    assert.deepEqual(authorize.asked, ["publish_content.apply"]);
  });
}

for (const route of ["push/plan", "push/execute"]) {
  test(`${route} refuses overwrite ticks from an API key with the exact 403, before opening the peer`, async (t) => {
    const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: new FailingPeerRepo(new Error("must not open the peer")) }));
    const server = await startTestServer(app, t);
    const response = await fetch(`${server}${PEER}/${route}`, {
      method: "POST", headers: { "content-type": "application/json", "x-kind": "api_key" },
      body: JSON.stringify({ ...SEND_BODIES[route], overwriteEntityKeys: ["post:1"] }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {
      error: "'overwriteEntityKeys' can only be sent from a signed-in admin session",
      code: "FORBIDDEN",
      details: { permission: "publish_content.apply", reason: "credential_kind_not_permitted" },
    });
  });
}

test("push/confirm with no parsed body is the exact 400 before the peer is opened", async () => {
  const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: new FailingPeerRepo(new Error("must not open the peer")) }), { json: false });
  assert.deepEqual(await dispatchJsonRequest(app, "POST", `${PEER}/push/confirm`), {
    status: 400, body: { error: "'planId' and 'planHash' (strings) are required", code: "VALIDATION_ERROR" },
  });
});

test("push/execute with no parsed body is the exact 400 before the peer is opened", async () => {
  const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: new FailingPeerRepo(new Error("must not open the peer")) }), { json: false });
  assert.deepEqual(await dispatchJsonRequest(app, "POST", `${PEER}/push/execute`), {
    status: 400, body: { error: "'bundleId' and 'confirmationToken' (strings) are required", code: "VALIDATION_ERROR" },
  });
});

test("push/plan with no parsed body plans everything and opens the peer", async () => {
  const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: new FailingPeerRepo(new PublishContentPeerNotFoundError({ message: "peer 'peer-1' was not found" })) }), { json: false });
  assert.deepEqual(await dispatchJsonRequest(app, "POST", `${PEER}/push/plan`), {
    status: 404, body: { error: "peer 'peer-1' was not found", code: "PEER_NOT_FOUND" },
  });
});

/** Deps with a real sealed peer `peer-1` and `send` as the peer's HTTP side. */
async function sealedPeerApp(send: HttpClientPort["send"]) {
  const keyring = new InMemoryKeyring();
  let ids = 0;
  const deps = routeDeps({
    publishContentPeerRepo: new InMemoryPublishContentPeerRepo(),
    siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring }),
    siteAssistantSecretKeyring: keyring,
    publishContentPeerHttpClient: { send },
    idGen: { newId: () => `peer-${++ids}` },
  });
  const created = await dispatchJsonRequest(routeApp(registerPublishContentPeerRoutes, deps), "POST", `${BASE}/peers`, {
    label: "Live", baseUrl: "https://live.example", remoteWorkspaceId: "remote", apiKey: "tovu_live_0123456789abcdef",
  });
  assert.equal(created.status, 201);
  return routeApp(registerPublishContentPeerTransportRoutes, deps);
}

test("push/execute with no overwrite ticks relays a body without overwriteEntityKeys and answers the peer's result", async () => {
  const sent: unknown[] = [];
  const app = await sealedPeerApp(async (request) => {
    sent.push(JSON.parse(String(request.body)));
    return { status: 200, headers: {}, bodyText: JSON.stringify({ restorePointId: "rp-1", runId: "run-1", changeSetIds: [] }) };
  });
  const result = await dispatchJsonRequest(app, "POST", `${PEER}/push/execute`, { bundleId: "bundle-1", confirmationToken: "token-1" });
  assert.equal(result.status, 200);
  assert.deepEqual(sent, [{ bundleId: "bundle-1", confirmationToken: "token-1" }]);
});

test("pull stages the peer's export here and answers 201 with the local bundle", async () => {
  const app = await sealedPeerApp(async () => ({
    status: 200, headers: {}, bodyText: JSON.stringify({
      artifactFormatVersion: PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, hashVersion: CONTENT_HASH_VERSION, sourceLabel: "Live", entities: [], blobManifest: [],
    }),
  }));
  const result = await dispatchJsonRequest(app, "POST", `${PEER}/pull`, {});
  assert.equal(result.status, 201);
  assert.equal(typeof (result.body as { bundleId: unknown }).bundleId, "string");
});


test("live restriction wins over workspace mismatch and credential opening follows all push admission", async t => {
  const previous = process.env.TOVU_RUNTIME_MODE;
  t.after(() => { if (previous === undefined) delete process.env.TOVU_RUNTIME_MODE; else process.env.TOVU_RUNTIME_MODE = previous; });
  const calls: string[] = [];
  const repo = new FailingPeerRepo(new PublishContentPeerNotFoundError({ message: "peer unopened" }));
  const find = repo.findById.bind(repo);
  repo.findById = async () => { calls.push("open"); return find(); };
  const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: repo, authorize: async () => { calls.push("authorize"); return { allowed: true, reason: "fixture" }; } }));
  process.env.TOVU_RUNTIME_MODE = "production";
  for (const action of ["plan", "confirm", "execute"]) {
    const denied = await dispatchJsonRequest(app, "POST", `${PEER}/push/${action}`.replace("/workspaces/ws/", "/workspaces/foreign/"), {});
    assert.deepEqual(denied, { status: 403, body: { error: PUBLISH_FROM_LIVE_SITE_ERROR, code: "PUBLISH_FROM_LIVE_SITE" } });
  }
  assert.deepEqual(calls, []);
  process.env.TOVU_RUNTIME_MODE = "local";
  assert.equal((await dispatchJsonRequest(app, "POST", `${PEER}/push/plan`, { scope: {} })).status, 400);
  assert.deepEqual(calls, ["authorize"]);
  calls.length = 0;
  assert.equal((await dispatchJsonRequest(app, "POST", `${PEER}/push/confirm`, { planId: "plan", planHash: "hash" })).status, 404);
  assert.deepEqual(calls, ["authorize", "open"]);
});


test('peer transport refusal retains the typed code and leaves unknown errors to the incident writer', () => {
  const err = new PublishContentPeerTransportError({ message: 'peer answered 401', code: 'PEER_REJECTED', redact: ({ text }) => ({ text }) }, { peerStatus: 401 });
  assert.deepEqual(knownPeerActionRefusal({ err }), { status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection.', code: 'PEER_REJECTED' } });
  assert.equal(knownPeerActionRefusal({ err: new Error('private network detail') }), undefined);
});

// Mutation: `discloseDetails: !res.req || !!res.locals?.principal` to `true` in the push routes' failureWriter.
for (const route of ["push/plan", "push/confirm", "push/execute"]) {
  test(`${route} reached without a signed-in person answers the anonymous 500: no details, only the error ID to report`, async (t) => {
    const app = routeApp(registerPublishContentPeerTransportRoutes, routeDeps({ publishContentPeerRepo: new FailingPeerRepo(new Error("must not open the peer")) }));
    const server = await startTestServer(app, t);
    const response = await fetch(`${server}${PEER}/${route}`, {
      method: "POST", headers: { "content-type": "application/json", "x-principal": "none" }, body: JSON.stringify(SEND_BODIES[route]),
    });
    const body = await response.json() as Record<string, unknown>;
    const copy = FAILURE_COPY[route]!;
    assert.equal(response.status, 500);
    assert.equal("details" in body, false);
    assert.equal(body.error, `${copy.message} ${copy.action.replace("Copy details and report this problem.", "Report this error ID.")} (error ${String(body.errorId)})`);
  });
}
