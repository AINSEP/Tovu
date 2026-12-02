import assert from "node:assert/strict";
import test from "node:test";
import { fakeOAuthServer, frozenClock } from "./fixtures/mcp-credentials-frozen.fixture.js";

test("frozenClock keeps millisecond and ISO readings in sync across independent clock updates", () => {
  const clock = frozenClock();
  const other = frozenClock("2026-01-01T00:00:00.000Z");

  assert.equal(clock.nowIso(), "2026-08-25T12:00:00.000Z");
  assert.equal(clock.nowMs(), Date.UTC(2026, 7, 25, 12));
  clock.set("2026-08-26T02:15:30.123+02:00");
  assert.equal(clock.nowIso(), "2026-08-26T00:15:30.123Z");
  assert.equal(clock.nowMs(), Date.UTC(2026, 7, 26, 0, 15, 30, 123));
  clock.set("2026-08-24T00:00:00.000Z");
  assert.equal(clock.nowIso(), "2026-08-24T00:00:00.000Z");
  assert.equal(clock.nowMs(), Date.UTC(2026, 7, 24));
  assert.equal(other.nowIso(), "2026-01-01T00:00:00.000Z");
  assert.equal(other.nowMs(), Date.UTC(2026, 0, 1));
});

test("fakeOAuthServer decodes each form, records requests in order and preserves reply status and JSON", async () => {
  const url = "https://auth.example.test/token";
  const server = fakeOAuthServer(request => {
    if (request.url !== url || request.form.grant_type !== "refresh_token" || request.form.refresh_token !== "fake+token & value") {
      return { status: 400, json: { error: "invalid_request" } };
    }
    return { json: { access_token: "renewed-token", token_type: "Bearer" } };
  });

  const success = await server.fetchFn(new URL(url), { method: "POST", body: new URLSearchParams({
    grant_type: "refresh_token", refresh_token: "fake+token & value",
  }) });
  assert.equal(success.status, 200);
  assert.equal(success.headers.get("content-type"), "application/json");
  assert.deepEqual(await success.json(), { access_token: "renewed-token", token_type: "Bearer" });

  const missingInit = await server.fetchFn(url);
  assert.equal(missingInit.status, 400);
  assert.deepEqual(await missingInit.json(), { error: "invalid_request" });
  const missingBody = await server.fetchFn(url, { method: "POST" });
  assert.equal(missingBody.status, 400);
  assert.deepEqual(await missingBody.json(), { error: "invalid_request" });
  assert.deepEqual(server.requests, [
    { url, form: { grant_type: "refresh_token", refresh_token: "fake+token & value" } },
    { url, form: {} },
    { url, form: {} },
  ]);
});
