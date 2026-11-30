import assert from "node:assert/strict";
import test from "node:test";
import { parseSupabaseJourneyCredential, readSupabaseSqlWitness, supabaseJourneyTarget, SUPABASE_WITNESS_SQL } from "../support/supabase-journey.js";

const credential = { projectRef: "abcdefghijklmnopqrst", accessToken: "sbp_unit_fixture_never_print_this_token" };

test("Supabase journey credentials stay out of the project-scoped read-only MCP target", () => {
  const parsed = parseSupabaseJourneyCredential({ json: JSON.stringify(credential) });
  assert.deepEqual(parsed, credential);
  const target = new URL(supabaseJourneyTarget({ credential: parsed }));
  assert.equal(target.origin, "https://mcp.supabase.com");
  assert.equal(target.pathname, "/mcp");
  assert.deepEqual(Object.fromEntries(target.searchParams), { project_ref: credential.projectRef, read_only: "true", features: "database" });
  assert.equal(target.toString().includes(credential.accessToken), false);
});

test("invalid fixture JSON, project references and blank tokens fail without echoing input", () => {
  for (const json of [credential.accessToken, "null", "[]", "{}", JSON.stringify({ ...credential, projectRef: "../another-project" }),
    JSON.stringify({ ...credential, accessToken: " " }), JSON.stringify({ ...credential, accessToken: "Bearer two words" })]) {
    assert.throws(() => parseSupabaseJourneyCredential({ json }), { message: "Supabase journey needs a credential JSON object with a lowercase 20-letter projectRef and a nonblank accessToken without whitespace." });
  }
});

test("independent SQL witness uses the read-only Management API and accepts its 201 result", async () => {
  const witness = { database_name: "postgres", database_oid: "18742", database_started_at: "1796010457" };
  let calls = 0;
  const request: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(String(url), `https://api.supabase.com/v1/projects/${credential.projectRef}/database/query/read-only`);
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${credential.accessToken}`);
    assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(init?.body)), { query: SUPABASE_WITNESS_SQL });
    assert.equal(init?.redirect, "error", "the credential must not follow a redirect");
    assert.ok(init?.signal instanceof AbortSignal, "vendor calls have a bounded deadline");
    return Response.json([witness], { status: 201 });
  };
  assert.deepEqual(await readSupabaseSqlWitness({ credential }, { request }), witness);
  assert.equal(calls, 1, "no retry can hide a failed vendor check");
});

test("independent SQL witness refuses failed, malformed and ambiguous vendor results without secret diagnostics", async () => {
  const responses = [new Response(credential.accessToken, { status: 401 }), new Response(credential.accessToken, { status: 201 }),
    Response.json([]), Response.json([{ database_name: "postgres", database_oid: "42" }, { database_name: "other", database_oid: "43" }]),
    Response.json([{ database_name: "postgres", database_oid: 42 }]), Response.json([{ database_name: "", database_oid: "42" }])];
  for (const response of responses) {
    await assert.rejects(readSupabaseSqlWitness({ credential }, { request: async () => response }), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^Supabase independent read/);
      assert.equal(JSON.stringify({ message: error.message, cause: error.cause }).includes(credential.accessToken), false);
      return true;
    });
  }
});

test("independent SQL witness redacts transport errors and never retries", async () => {
  let calls = 0;
  await assert.rejects(readSupabaseSqlWitness({ credential }, { request: async () => {
    calls++;
    throw new Error(`authorization rejected: ${credential.accessToken}`);
  } }), { message: "Supabase independent read could not reach the Management API; check network access and the project credential." });
  assert.equal(calls, 1);
});
