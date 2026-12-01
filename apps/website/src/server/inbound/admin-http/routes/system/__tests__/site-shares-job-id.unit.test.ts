import assert from "node:assert/strict";
import test from "node:test";

import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { readShareInput, readStaticShareInput } from "../site-shares.js";

/**
 * @file F6 fix wave (L12 Stryker top-10, site-shares.ts:14 regex anchors). The share-job body accepts
 * only an optional `jobId` that is exactly a 36-character lower-case UUID shape.
 */

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const refused = (error: unknown) => error instanceof SiteShareRefusal && error.code === "INVALID_INPUT";

test("an absent body, an empty body and a UUID-shaped jobId are accepted", () => {
  assert.deepEqual(readShareInput({ body: undefined }), {});
  assert.deepEqual(readShareInput({ body: {} }), {});
  assert.deepEqual(readShareInput({ body: { jobId: ID } }), { jobId: ID });
});

test("static share selection preserves ordered themes and the explicit expiry without mutating the body", () => {
  const body = Object.freeze({ themeIds: Object.freeze(["zoran-poster", "zoran-editorial"]), expiresInDays: 7 });
  assert.deepEqual(readStaticShareInput({ body }), { themeIds: ["zoran-poster", "zoran-editorial"], expiresInDays: 7 });
  assert.deepEqual(body, { themeIds: ["zoran-poster", "zoran-editorial"], expiresInDays: 7 });
});

test("static share expiry keeps Never distinct from an omitted choice and rejects unsupported durations", () => {
  assert.deepEqual(readStaticShareInput({ body: undefined }), {});
  assert.deepEqual(readStaticShareInput({ body: {} }), {});
  for (const expiresInDays of [null, 7, 30, 90]) {
    assert.deepEqual(readStaticShareInput({ body: { expiresInDays } }), { expiresInDays });
  }
  for (const expiresInDays of [0, -1, 14, 91, "30", true, {}]) {
    assert.throws(() => readStaticShareInput({ body: { expiresInDays } }), error =>
      error instanceof SiteShareRefusal && error.code === "INVALID_INPUT"
      && error.message === "A share link can expire after 7, 30 or 90 days, or never.");
  }
});

for (const [label, body] of [
  ["a leading-junk id", { jobId: `x${ID}` }], ["a trailing-junk id", { jobId: `${ID}x` }], ["a trailing newline", { jobId: `${ID}\n` }],
  ["an upper-case id", { jobId: ID.toUpperCase() }], ["a 35-char id", { jobId: ID.slice(1) }], ["a numeric id", { jobId: 7 }],
  ["an extra key", { jobId: ID, share: true }], ["an array body", [ID]], ["a string body", ID],
] as const) {
  test(`the share-job body refuses ${label} as INVALID_INPUT`, () => {
    assert.throws(() => readShareInput({ body }), refused);
  });
}
