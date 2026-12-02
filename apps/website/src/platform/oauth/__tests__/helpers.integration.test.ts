import assert from "node:assert/strict";
import test from "node:test";
import { startDiscoveryFixture } from "./helpers.js";

test("the registration fixture rejects a missing or wrong content type and accepts JSON with charset", async () => {
  const fixture = await startDiscoveryFixture({ registrations: [{ client_id: "first" }, { client_id: "second" }] });
  try {
    const rejectedHeaders: HeadersInit[] = [{}, { "content-type": "text/plain" }];
    for (const headers of rejectedHeaders) {
      const response = await fetch(`${fixture.origin}/oauth2/register`, { method: "POST", headers });
      assert.equal(response.status, 415);
      assert.deepEqual(await response.json(), { error: "invalid_client_metadata" });
    }
    for (const clientId of ["first", "second", "second"]) {
      const response = await fetch(`${fixture.origin}/oauth2/register`, {
        method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body: '{"client_name":"Tovu"}',
      });
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { client_id: clientId });
    }
    assert.deepEqual(fixture.requests.map(({ method, url, body }) => ({ method, url, body })), [
      { method: "POST", url: "/oauth2/register", body: "" },
      { method: "POST", url: "/oauth2/register", body: "" },
      { method: "POST", url: "/oauth2/register", body: '{"client_name":"Tovu"}' },
      { method: "POST", url: "/oauth2/register", body: '{"client_name":"Tovu"}' },
      { method: "POST", url: "/oauth2/register", body: '{"client_name":"Tovu"}' },
    ]);
  } finally { await fixture.close(); }
});

test("the discovery fixture publishes custom scopes, missing endpoints and scripted token responses", async () => {
  const fixture = await startDiscoveryFixture({
    resourcePath: "/tenant/mcp", resourceScopes: ["notes:read", "notes:write"],
    metadata: { registration_endpoint: null, response_types_supported: ["code", "id_token"] },
    token: { status: 400, json: { error: "invalid_grant" } },
  });
  try {
    const resource = await fetch(fixture.resourceUrl);
    assert.equal(resource.status, 401);
    assert.equal(resource.headers.get("www-authenticate"), `Bearer resource_metadata="${fixture.origin}/.well-known/oauth-protected-resource/tenant/mcp", scope="notes:read notes:write"`);
    assert.deepEqual(await resource.json(), { error: "unauthorized" });
    const metadata = await fetch(`${fixture.origin}/.well-known/oauth-authorization-server`);
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), {
      issuer: fixture.origin,
      authorization_endpoint: `${fixture.origin}/oauth2/authorize`, token_endpoint: `${fixture.origin}/oauth2/token`,
      grant_types_supported: ["authorization_code", "refresh_token"], response_types_supported: ["code", "id_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "none", "client_secret_post"],
      scopes_supported: ["notes:read", "notes:write"],
    });
    const token = await fetch(`${fixture.origin}/oauth2/token`, { method: "POST", body: "refresh_token=revoked" });
    assert.equal(token.status, 400);
    assert.deepEqual(await token.json(), { error: "invalid_grant" });
    const missing = await fetch(`${fixture.origin}/unregistered`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { detail: "Not Found" });
    assert.deepEqual(fixture.requests.map(({ url }) => url), [
      "/tenant/mcp", "/.well-known/oauth-authorization-server", "/oauth2/token", "/unregistered",
    ]);
  } finally { await fixture.close(); }
});
