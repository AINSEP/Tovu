import assert from "node:assert/strict";
import test from "node:test";
import { OAuthError } from "@jini-ai/oauth";
import {
  assertOAuthRejects,
  assertOAuthThrows,
  createFetchDouble,
  createTestClock,
} from "./helpers.js";

test("an empty fetch script supplies a JSON object and records GET defaults", async () => {
  const double = createFetchDouble([]);
  const response = await double.fetchFn(new URL("https://auth.example/metadata"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(await response.text(), "{}");
  assert.equal(double.callCount(), 1);
  assert.deepEqual(double.requests, [{
    url: "https://auth.example/metadata", method: "GET", headers: {},
    body: new URLSearchParams(), redirect: undefined,
  }]);
});

test("the fetch recorder preserves form credentials and repeats the last scripted response", async () => {
  const double = createFetchDouble([
    { status: 201, json: { client_id: "first-client" } },
    { status: 202, text: "", json: { mustNotReplaceEmptyText: true } },
  ]);
  const first = await double.fetchFn("https://auth.example/register", {
    method: "POST", headers: { authorization: "Bearer fixture" },
    body: "code=a%2Bb&scope=read+write", redirect: "error",
  });
  assert.equal(first.status, 201);
  assert.equal(await first.text(), '{"client_id":"first-client"}');
  for (let call = 0; call < 2; call += 1) {
    const response = await double.fetchFn("https://auth.example/register", { body: new URLSearchParams({ ignored: "value" }) });
    assert.equal(response.status, 202);
    assert.equal(await response.text(), "");
  }
  assert.equal(double.callCount(), 3);
  assert.deepEqual(double.requests[0], {
    url: "https://auth.example/register", method: "POST", headers: { authorization: "Bearer fixture" },
    body: new URLSearchParams("code=a%2Bb&scope=read+write"), redirect: "error",
  });
  assert.deepEqual(double.requests.slice(1), Array.from({ length: 2 }, () => ({
    url: "https://auth.example/register", method: "GET", headers: {}, body: new URLSearchParams(), redirect: undefined,
  })));
});

test("a scripted fetch failure is recorded once and the next call advances to recovery", async () => {
  const failure = new Error("fixture connection refused");
  const double = createFetchDouble([{ throws: failure }, { json: { recovered: true } }]);
  await assert.rejects(double.fetchFn("https://auth.example/token", { method: "POST", body: "refresh_token=old" }), error => error === failure);
  assert.equal(double.callCount(), 1);
  assert.deepEqual(double.requests, [{
    url: "https://auth.example/token", method: "POST", headers: {},
    body: new URLSearchParams("refresh_token=old"), redirect: undefined,
  }]);
  assert.equal(await (await double.fetchFn("https://auth.example/token")).text(), '{"recovered":true}');
  assert.equal(double.callCount(), 2);
});

test("fetch scripts preserve falsy JSON scalars so malformed-response cases cannot become objects", async () => {
  for (const [json, expected] of [[false, "false"], [0, "0"], ["", '""']] as const) {
    const double = createFetchDouble([{ json }]);
    const response = await double.fetchFn("https://auth.example/token");
    assert.equal(await response.text(), expected);
    assert.equal(double.callCount(), 1);
  }
});

test("the test clock advances in milliseconds and setIso replaces rather than offsets time", () => {
  const clock = createTestClock();
  assert.equal(clock.nowMs(), Date.parse("2026-08-25T12:00:00.000Z"));
  assert.equal(clock.nowIso(), "2026-08-25T12:00:00.000Z");
  clock.advance(1501);
  assert.equal(clock.nowIso(), "2026-08-25T12:00:01.501Z");
  clock.setIso("2030-02-03T04:05:06.000Z");
  assert.equal(clock.nowMs(), Date.parse("2030-02-03T04:05:06.000Z"));
  clock.advance(-1);
  assert.equal(clock.nowIso(), "2030-02-03T04:05:05.999Z");
  assert.equal(createTestClock("2001-01-01T00:00:00.000Z").nowIso(), "2001-01-01T00:00:00.000Z");
});

test("assertOAuthRejects returns the original coded error and refuses success, foreign errors and wrong codes", async () => {
  const oauth = new OAuthError({ code: "OAUTH_INVALID_GRANT", message: "expired grant", operatorAction: "Reconnect." });
  assert.equal(await assertOAuthRejects(async () => { throw oauth; }, "OAUTH_INVALID_GRANT"), oauth);
  // These are deliberate contract tests of the assertion helper: a false positive here can hide a protocol regression.
  for (const call of [
    async () => "unexpected success",
    async () => { throw Object.assign(new Error("foreign failure"), { code: "OAUTH_INVALID_GRANT" }); },
    async () => { throw { code: "OAUTH_INVALID_GRANT" }; },
    async () => { throw "provider failure"; },
    async () => { throw new OAuthError({ code: "OAUTH_INVALID_REQUEST", message: "wrong code", operatorAction: "Fix input." }); },
  ]) {
    await assert.rejects(assertOAuthRejects(call, "OAUTH_INVALID_GRANT"), { name: "AssertionError", code: "ERR_ASSERTION" });
  }
});

test("assertOAuthThrows returns the original coded error and refuses success, foreign errors and wrong codes", () => {
  const oauth = new OAuthError({ code: "OAUTH_INVALID_GRANT", message: "expired grant", operatorAction: "Reconnect." });
  assert.equal(assertOAuthThrows(() => { throw oauth; }, "OAUTH_INVALID_GRANT"), oauth);
  for (const call of [
    () => "unexpected success",
    () => { throw Object.assign(new Error("foreign failure"), { code: "OAUTH_INVALID_GRANT" }); },
    () => { throw { code: "OAUTH_INVALID_GRANT" }; },
    () => { throw "provider failure"; },
    () => { throw new OAuthError({ code: "OAUTH_INVALID_REQUEST", message: "wrong code", operatorAction: "Fix input." }); },
  ]) {
    assert.throws(() => assertOAuthThrows(call, "OAUTH_INVALID_GRANT"), { name: "AssertionError", code: "ERR_ASSERTION" });
  }
});
