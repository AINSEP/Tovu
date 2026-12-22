import { parseTovuStoreMeta } from "#src/platform/secrets/vault-kinds";
import { createHash } from "node:crypto";
import { CREDENTIAL_MESSAGES, CredentialInputError, normalizeCredentialToken } from "@jini-ai/platform/secrets/credential-token";
import { assertCredentialFreeField } from "#src/contracts/core/credential-token";
import { MEDIA_PROVIDERS } from "@jini-ai/integrations/media-providers/catalog";
import { createTovuStoreVault } from "#src/platform/secrets/vault-kinds";
import { createRouteIncidentReporter } from "./helpers/route-incident-reporter.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { resolveMediaProviderCredential } from "@jini-ai/cms/media/site/provider-credential-store";
import { createRouteDeps } from "../runtime/composition/app.js";
import { registerAuthRoutes, requireAdminSession } from "../inbound/admin-http/dev-auth.js";
import { createMediaModule } from "../runtime/composition/modules/media.js";
import type { RouteDeps } from "../routes/types.js";
import { bootAuthenticated, loginAsBarePrincipal, startTestServer } from "./helpers/http-test-server.js";

const MEDIA_CREDENTIAL_POLICY = { ownerKey: "tovu", legacyIds: { grok: ["xai-grok-imagine"] },
  parseMeta: ({ meta }: { meta: unknown }) => parseTovuStoreMeta({ kind: "media-provider", meta }) as { baseUrl: string | null; model: string | null } };
const MEDIA_CREDENTIAL_BINDINGS = { vaultPolicy: MEDIA_CREDENTIAL_POLICY,
  credentialPolicy: { assertCredentialFreeField, normalizeCredentialToken }, builtInProviderIds: new Set(MEDIA_PROVIDERS.map(provider => provider.id)),
  credentialInputMessage: ({ error }: { error: unknown }) => error instanceof CredentialInputError ? error.message : undefined,
  storageMessage: CREDENTIAL_MESSAGES.storage, sha256Hex: ({ text }: { text: string }) => createHash("sha256").update(text).digest("hex"),
  createVault: (required: Omit<Parameters<typeof createTovuStoreVault>[0], "kind">) => createTovuStoreVault({ ...required, kind: "media-provider" }),
};


/**
 * @file Route-level tests for the 2 media-provider-credential routes (GET/PUT
 * `.../media/providers`) — real Express app, real session auth, real HTTP, real sealing.
 *
 * What matters most: a key survives a PUT→GET round trip as markers only and never appears in any
 * response body, the whole-map-replace contract really deletes an omitted provider over the wire,
 * a UI-spelled provider id is rejected at the boundary, and the `503 SECRET_STORE_UNCONFIGURED`
 * branch fails closed — simulated with a `KeyringPort` double swapped in for that one test.
 */

const WORKSPACE_ID = "workspace-local";
const PROVIDERS_PATH = `/api/admin/v1/workspaces/${WORKSPACE_ID}/media/providers`;

/** Always fails — simulates a missing `TOVU_SITE_KEY` without touching real env state. */
class BrokenKeyring implements KeyringPort {
  async activeKey(): Promise<{ readonly keyId: string }> {
    throw new Error("no site key: TOVU_SITE_KEY is not set and allowFileFallback is disabled");
  }
  async deriveSigningSecret(): Promise<Uint8Array> {
    throw new Error("no site key");
  }
  async derive(): Promise<Uint8Array> {
    throw new Error("no site key");
  }
}

function buildTestApp(overrides: Partial<RouteDeps> = {}): { app: express.Express; deps: RouteDeps } {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = { ...createRouteDeps(), ...overrides };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  createMediaModule(deps).registerRoutes?.({ errors: routeErrors, app });
  return { app, deps };
}

function get(baseUrl: string, path: string, cookie: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { headers: { cookie } });
}
// Jini d8b2d7403: a whole-set PUT must carry GET's ETag back in If-Match (missing/stale is 409), so
// this client reads first exactly as the tab does. A caller GET refuses gets no ETag and sends none.
async function put(baseUrl: string, path: string, cookie: string, body: unknown): Promise<Response> {
  const etag = (await get(baseUrl, path, cookie)).headers.get("etag");
  return fetch(`${baseUrl}${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie, ...(etag ? { "if-match": etag } : {}) },
    body: JSON.stringify(body),
  });
}

test("both routes require a session — an unauthenticated caller never reaches them", async (t) => {
  const { app } = buildTestApp();
  const baseUrl = await startTestServer(app, t);

  assert.equal((await get(baseUrl, PROVIDERS_PATH, "")).status, 401);
  assert.equal((await put(baseUrl, PROVIDERS_PATH, "", {})).status, 401);
});

test("bare and wrong-grant sessions cannot read or replace provider credentials", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  assert.equal((await put(baseUrl, PROVIDERS_PATH, cookie, { openai: { apiKey: "sk-original-4242" } })).status, 200);
  const before = structuredClone(await deps.mediaProviderCredentialRepo.listByWorkspaceId({ workspaceId: deps.workspaceId }));
  const bareCookie = await loginAsBarePrincipal(deps, baseUrl);
  const me = await get(baseUrl, "/api/admin/v1/auth/me", bareCookie);
  assert.equal(me.status, 200);
  const principal = await me.json() as { user: { id: string } };
  const policyId = "media-provider-route-test-policy";
  await deps.policyRepo.save({ version: 1, id: policyId, workspaceId: deps.workspaceId, name: policyId, isBuiltin: false, isFrozen: false });
  await deps.principalPolicyRepo.save({ id: "media-provider-route-test-link", workspaceId: deps.workspaceId, principalId: principal.user.id, policyId });

  for (const grant of [null, "media.write", "media.read"]) {
    if (grant) await deps.policyPermissionRepo.save({
      id: `media-provider-route-${grant}`, workspaceId: deps.workspaceId, policyId,
      permission: grant, resourceType: null, constraintJson: null,
    });
    const read = await get(baseUrl, PROVIDERS_PATH, bareCookie);
    if (grant === "media.read") {
      assert.equal(read.status, 200, "media.read permits reading markers");
    } else {
      assert.equal(read.status, 403, await read.clone().text());
      const denied = await read.json() as { code: string; details: { permission: string } };
      assert.equal(denied.code, "FORBIDDEN");
      assert.equal(denied.details.permission, "media.read");
    }
    for (const body of [{ openai: { apiKey: "sk-attacker-9999" } }, {}]) {
      const write = await put(baseUrl, PROVIDERS_PATH, bareCookie, body);
      assert.equal(write.status, 403, await write.clone().text());
      const denied = await write.json() as { code: string; details: { permission: string } };
      assert.equal(denied.code, "FORBIDDEN");
      assert.equal(denied.details.permission, "admin.integrations.manage");
      assert.deepEqual(await deps.mediaProviderCredentialRepo.listByWorkspaceId({ workspaceId: deps.workspaceId }), before, "denied writes must neither replace nor wipe the credentials");
    }
  }
  assert.equal((await resolveMediaProviderCredential(
    { deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: deps.mediaProviderCredentialRepo, sealer: deps.siteAssistantSecretSealer }, workspaceId: deps.workspaceId, providerId: "openai" },
  ))?.apiKey, "sk-original-4242");
});

test("a workspace id that is not this site's is 404 on both routes", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const otherPath = "/api/admin/v1/workspaces/some-other-workspace/media/providers";

  assert.equal((await get(baseUrl, otherPath, cookie)).status, 404);
  assert.equal((await put(baseUrl, otherPath, cookie, {})).status, 404);
});

test("GET on a never-configured workspace returns an empty map, not an error", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await get(baseUrl, PROVIDERS_PATH, cookie);
  assert.equal(res.status, 200);
  // `{}` is a real answer meaning "reached, manages nothing" — distinct from unreachable.
  assert.deepEqual(await res.json(), {});
});

test("a key PUT over HTTP round-trips through GET as markers, and never appears in any body", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const secret = "sk-live-EXAMPLE-DUMMY-4242";

  const putRes = await put(baseUrl, PROVIDERS_PATH, cookie, {
    openai: { apiKey: secret, baseUrl: "https://api.openai.com/v1", model: "dall-e-3" },
  });
  assert.equal(putRes.status, 200, await putRes.clone().text());
  assert.ok(!(await putRes.clone().text()).includes(secret), "PUT response must not echo the key");
  assert.deepEqual(await putRes.json(), {
    openai: { baseUrl: "https://api.openai.com/v1", model: "dall-e-3", apiKeyConfigured: true, apiKeyTail: "4242", apiKeyHint: { length: secret.length, last4: "4242" } },
  });

  const getRes = await get(baseUrl, PROVIDERS_PATH, cookie);
  assert.ok(!(await getRes.clone().text()).includes(secret), "GET response must not echo the key");
  assert.deepEqual(await getRes.json(), {
    openai: { baseUrl: "https://api.openai.com/v1", model: "dall-e-3", apiKeyConfigured: true, apiKeyTail: "4242", apiKeyHint: { length: secret.length, last4: "4242" } },
  });
});

test("omitting a provider from a later PUT deletes it, over the wire", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  await put(baseUrl, PROVIDERS_PATH, cookie, {
    openai: { apiKey: "sk-one-1111" },
    fal: { apiKey: "fal-two-2222" },
  });
  await put(baseUrl, PROVIDERS_PATH, cookie, { openai: { apiKeyConfigured: true, apiKeyTail: "1111" } });

  const body = (await (await get(baseUrl, PROVIDERS_PATH, cookie)).json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body), ["openai"]);
});

test("editing baseUrl without resending the key keeps the stored key", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  await put(baseUrl, PROVIDERS_PATH, cookie, { grok: { apiKey: "xai-keep-8888" } });
  await put(baseUrl, PROVIDERS_PATH, cookie, {
    grok: { apiKeyConfigured: true, apiKeyTail: "8888", baseUrl: "https://api.x.ai/v1" },
  });

  const body = (await (await get(baseUrl, PROVIDERS_PATH, cookie)).json()) as Record<
    string,
    { apiKeyConfigured?: boolean; apiKeyTail?: string; baseUrl?: string }
  >;
  assert.equal(body["grok"]?.apiKeyConfigured, true);
  assert.equal(body["grok"]?.apiKeyTail, "8888");
  assert.equal(body["grok"]?.baseUrl, "https://api.x.ai/v1");
  assert.deepEqual(await resolveMediaProviderCredential(
    { deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: deps.mediaProviderCredentialRepo, sealer: deps.siteAssistantSecretSealer }, workspaceId: deps.workspaceId, providerId: "grok" },
  ), { apiKey: "xai-keep-8888", baseUrl: "https://api.x.ai/v1", model: null });
});

test("a legacy alias provider id is rejected at the write boundary with a 400", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  // 18f87e53d: xAI is persisted as `grok`; `xai-grok-imagine` is now the lookup-only alias a write refuses.
  const res = await put(baseUrl, PROVIDERS_PATH, cookie, { "xai-grok-imagine": { apiKey: "k-1234" } });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "MEDIA_PROVIDER_CREDENTIAL_VALIDATION_ERROR");

  // ...and nothing was stored under the bad id.
  assert.deepEqual(await (await get(baseUrl, PROVIDERS_PATH, cookie)).json(), {});
});

test("a missing site key is a 503 SECRET_STORE_UNCONFIGURED, not a 500", async (t) => {
  const brokenKeyring = new BrokenKeyring();
  const { app } = buildTestApp({
    siteAssistantSecretKeyring: brokenKeyring,
    siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring: brokenKeyring }),
  });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await put(baseUrl, PROVIDERS_PATH, cookie, { openai: { apiKey: "sk-nope-0000" } });
  assert.equal(res.status, 503);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "SECRET_STORE_UNCONFIGURED");
});

test("an empty map clears everything over the wire", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  await put(baseUrl, PROVIDERS_PATH, cookie, { openai: { apiKey: "sk-gone-3333" } });
  assert.deepEqual(await (await put(baseUrl, PROVIDERS_PATH, cookie, {})).json(), {});
  assert.deepEqual(await (await get(baseUrl, PROVIDERS_PATH, cookie)).json(), {});
});

// Settings saves and clears keys with this batch PATCH; `PATCH /media/:mediaId` shares its shape.
test("the batch PATCH reaches the provider route, not the media update route: a key saves and clears", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const patch = (body: unknown) => fetch(`${baseUrl}${PROVIDERS_PATH}`, {
    method: "PATCH", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body),
  });
  const storedProviders = async () => Object.keys(await (await get(baseUrl, PROVIDERS_PATH, cookie)).json() as Record<string, unknown>);

  const saved = await patch({ removes: [], patches: [{ providerId: "openai", fields: { apiKey: "sk-batch-4242" } }] });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(await storedProviders(), ["openai"]);

  const cleared = await patch({ removes: ["openai"], patches: [] });
  assert.equal(cleared.status, 200, await cleared.clone().text());
  assert.deepEqual(await storedProviders(), []);
});
