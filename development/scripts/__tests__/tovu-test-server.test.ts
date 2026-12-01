import "../../../apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { loginBarePrincipal, loginOwner, startTovuServer } from "../lib/tovu-test-server.js";

async function loginEndpoint({ t, status = 200, cookie }: {
  t: TestContext; status?: number; cookie?: string;
}, _optional = {}) {
  const requests: { method: string | undefined; url: string | undefined; contentType: string | undefined; body: unknown }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method, url: request.url, contentType: request.headers["content-type"], body: JSON.parse(body) });
    response.statusCode = status;
    if (cookie !== undefined) response.setHeader("set-cookie", cookie);
    response.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

for (const [cookie, expected] of [
  ["owner-session=abc; Path=/; HttpOnly", "owner-session=abc"],
  ["owner-session=plain", "owner-session=plain"],
  [undefined, ""],
] as const) test(`owner login returns only the cookie pair (${String(cookie)})`, async t => {
  const endpoint = await loginEndpoint({ t, cookie });
  assert.equal(await loginOwner(endpoint.baseUrl), expected);
  assert.deepEqual(endpoint.requests, [{
    method: "POST", url: "/api/admin/v1/auth/login", contentType: "application/json",
    body: { username: "admin", password: "tovu-dev" },
  }]);
});

test("owner login rejects non-200 replies even when they include a cookie", async t => {
  const endpoint = await loginEndpoint({ t, status: 401, cookie: "rejected=1" });
  await assert.rejects(loginOwner(endpoint.baseUrl), { name: "Error", message: "owner login failed with 401" });
  assert.equal(endpoint.requests.length, 1);
});

test("bare login registers linked credentials and handles missing cookies and refusal", async t => {
  const app = await startTovuServer();
  t.after(() => app.close());
  await app.routeDeps.identityReady;
  const now = "2026-11-30T12:34:56.000Z";
  t.mock.method(app.routeDeps.clock, "nowIso", () => now);
  const principals = t.mock.method(app.routeDeps.principalRepo, "save");
  const users = t.mock.method(app.routeDeps.userRepo, "save");
  const hashes = t.mock.method(app.routeDeps.passwordHasher, "hash");
  for (const scenario of [
    { cookie: "bare-session=abc; HttpOnly", expected: "bare-session=abc", status: 200 },
    { cookie: undefined, expected: "", status: 200 },
    { cookie: "rejected=1", expected: "", status: 403 },
  ]) {
    const endpoint = await loginEndpoint({ t, ...scenario });
    const pending = loginBarePrincipal(app.routeDeps, endpoint.baseUrl);
    if (scenario.status === 200) assert.equal(await pending, scenario.expected);
    else await assert.rejects(pending, { name: "Error", message: "bare-principal login failed with 403" });
    assert.equal(endpoint.requests.length, 1);
    const request = endpoint.requests[0]!;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/api/admin/v1/auth/login");
    assert.equal(request.contentType, "application/json");
    const body = request.body as { username: string; password: string };
    assert.match(body.username, /^contract-probe-bare-[0-9a-f]{8}$/);
    assert.equal(body.password, "contract-probe-pw");
    const principal = principals.mock.calls.at(-1)!.arguments[0];
    const user = users.mock.calls.at(-1)!.arguments[0];
    assert.deepEqual(principal, {
      id: `bare-${body.username}`, workspaceId: app.routeDeps.workspaceId, kind: "user",
      displayName: "No Grants (openapi contract probe)", status: "active", createdAt: now,
    });
    assert.deepEqual(user, {
      principalId: principal.id, workspaceId: app.routeDeps.workspaceId, username: body.username,
      passwordHash: await hashes.mock.calls.at(-1)!.result,
    });
    assert.deepEqual(hashes.mock.calls.at(-1)!.arguments, [{ password: "contract-probe-pw" }]);
    assert.notEqual(user.passwordHash, body.password);
  }
  assert.equal(principals.mock.calls.length, 3);
  assert.equal(users.mock.calls.length, 3);
});
