import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";

import {
  accessToken, appended, consentRedirect, providerOrigin, PUBLIC_URL,
  startAcmeProvider, stopAcmeProvider,
} from "./fixtures/acme-provider.js";

// These checks keep the shared provider strict: accepting a bad request here would
// let the composition's OAuth and table integration tests pass with broken clients.
before(startAcmeProvider);
after(stopAcmeProvider);

function issueCode({ verifier }: { verifier: string }, _optional = {}): string {
  const authorization = new URL("https://auth.acme.test/authorize");
  authorization.searchParams.set("redirect_uri", `${PUBLIC_URL}/callback`);
  authorization.searchParams.set("state", "fixture-state");
  authorization.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  const redirect = new URL(consentRedirect(authorization.href));
  assert.equal(redirect.pathname, "/callback");
  assert.equal(redirect.searchParams.get("state"), "fixture-state");
  const code = redirect.searchParams.get("code");
  assert.equal(typeof code, "string");
  assert.notEqual(code, "");
  return code!;
}

async function exchange({ fields }: { fields: Record<string, string> }, _optional = {}) {
  const response = await fetch(`${providerOrigin}/token`, { method: "POST", body: new URLSearchParams(fields) });
  return { status: response.status, body: await response.json() };
}

test("ACME provider redeems a matching PKCE code exactly once", async () => {
  const verifier = "matching-pkce-verifier-for-the-provider-fixture";
  const code = issueCode({ verifier });
  assert.deepEqual(await exchange({ fields: { code, code_verifier: verifier } }), {
    status: 200,
    body: { access_token: `acme-access-${"z".repeat(24)}`, refresh_token: `acme-refresh-${"w".repeat(24)}`, token_type: "Bearer", expires_in: 3600, scope: "acme.files" },
  });
  assert.deepEqual(await exchange({ fields: { code, code_verifier: verifier } }), {
    status: 400, body: { error: "invalid_grant" },
  });
});

test("ACME provider rejects a wrong PKCE verifier and consumes the failed code", async () => {
  const verifier = "correct-pkce-verifier-for-the-provider-fixture";
  const code = issueCode({ verifier });
  assert.deepEqual(await exchange({ fields: { code, code_verifier: "wrong-verifier" } }), {
    status: 400, body: { error: "invalid_grant" },
  });
  assert.deepEqual(await exchange({ fields: { code, code_verifier: verifier } }), {
    status: 400, body: { error: "invalid_grant" },
  });
});

test("ACME provider refuses missing codes, unknown codes and missing verifiers", async () => {
  const code = issueCode({ verifier: "non-empty-verifier" });
  const requests: Record<string, string>[] = [{}, { code: "never-issued", code_verifier: "non-empty-verifier" }, { code }];
  for (const fields of requests) {
    assert.deepEqual(await exchange({ fields }), { status: 400, body: { error: "invalid_grant" } });
  }
});

test("ACME table lookup requires both the known table and the issued bearer", async () => {
  for (const [table, bearer, status] of [
    ["T1", accessToken, 200], ["T1", "wrong-token", 404], ["unknown", accessToken, 404],
  ] as const) {
    const response = await fetch(`${providerOrigin}/tables/${table}`, { headers: { authorization: `Bearer ${bearer}` } });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), {});
  }
});

test("ACME table writes reject wrong bearers and malformed paths without appending rows", async (t) => {
  const beforeRows = appended.slice();
  t.after(() => { appended.splice(0, appended.length, ...beforeRows); });
  for (const [pathname, bearer] of [
    ["/tables/T1/rows", "wrong-token"], ["/tables/T1/not-rows", accessToken],
  ] as const) {
    const response = await fetch(`${providerOrigin}${pathname}`, {
      method: "POST", headers: { authorization: `Bearer ${bearer}` }, body: '{"title":"rejected"}',
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {});
    assert.deepEqual(appended, beforeRows);
  }
});

test("ACME table writes retain the decoded table, idempotency key and submitted JSON", async (t) => {
  const beforeRows = appended.slice();
  t.after(() => { appended.splice(0, appended.length, ...beforeRows); });
  const response = await fetch(`${providerOrigin}/tables/team%20notes/rows`, {
    method: "POST", headers: { authorization: `Bearer ${accessToken}`, "idempotency-key": "submission-42" },
    body: '{"title":"Accepted","count":3}',
  });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), {});
  assert.deepEqual(appended, [...beforeRows, {
    table: "team notes", idempotencyKey: "submission-42", body: { title: "Accepted", count: 3 },
  }]);
});
