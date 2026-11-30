import assert from "node:assert/strict";
import test from "node:test";
import { readPublishedMarker } from "../../e2e/support/deployment-publish-witness.js";

const marker = "publish-e2e-repeat-unique";
const previousMarker = "publish-e2e-initial-unique";

function fixture({ status = 200, body = marker, contentType = "text/html; charset=utf-8" } = {}, _optional = {}) {
  return { get: async () => ({ status: () => status, text: async () => body,
    headers: () => ({ "content-type": contentType }) }) };
}

test("repeat publish witness accepts only the new HTML marker without the old marker", async () => {
  const result = await readPublishedMarker({ request: fixture(), url: "https://example.test/site/post",
    marker, previousMarker });
  assert.equal(result.ready, true);
  assert.equal(result.markerPresent, true);
  assert.equal(result.previousMarkerAbsent, true);
  assert.equal(result.status, 200);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.bytes, Buffer.byteLength(marker));
});

for (const [name, options] of [
  ["old deployment", { body: previousMarker }],
  ["mixed deployment", { body: `${marker} ${previousMarker}` }],
  ["HTTP error containing marker", { status: 404 }],
  ["redirect containing marker", { status: 302 }],
  ["non-HTML response", { contentType: "application/json" }],
] as const) {
  test(`repeat publish witness rejects ${name}`, async () => {
    const result = await readPublishedMarker({ request: fixture(options),
      url: "https://example.test/site/post", marker, previousMarker });
    assert.equal(result.ready, false);
  });
}

test("fresh publish witness permits no previous marker and does not expose body text", async () => {
  const secret = "private-response-text";
  const result = await readPublishedMarker({ request: fixture({ body: `${marker} ${secret}` }),
    url: "https://example.test/site/post", marker });
  assert.equal(result.ready, true);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test("publish witness refuses an empty marker instead of accepting every page", async () => {
  const result = await readPublishedMarker({ request: fixture(), url: "https://example.test/site/post", marker: "" });
  assert.equal(result.ready, false);
  assert.equal(result.markerPresent, false);
});

test("publish witness makes one bounded uncached read without following redirects", async () => {
  const calls: unknown[] = [];
  const request = { get: async (...args: unknown[]) => { calls.push(args); return fixture().get(); } };
  await readPublishedMarker({ request, url: "https://example.test/site/post", marker });
  assert.deepEqual(calls, [["https://example.test/site/post", {
    timeout: 10_000, maxRedirects: 0, headers: { "cache-control": "no-cache" },
  }]]);
});

test("publish witness records transport and body failures without leaking raw errors", async () => {
  const secret = "private-error-text";
  const failedRead = async (): Promise<never> => { throw new Error(secret); };
  for (const request of [
    { get: failedRead },
    { get: async () => ({ status: () => 200, headers: () => ({ "content-type": "text/html" }), text: failedRead }) },
  ]) {
    const result = await readPublishedMarker({ request, url: "https://example.test/site/post", marker });
    assert.equal(result.ready, false);
    assert.equal(result.status, 0);
    assert.equal(result.readFailed, true);
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
});
