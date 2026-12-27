import assert from "node:assert/strict";
import test from "node:test";
import prepare from "../tools/prepare-submission.mjs";

const siteOrigin = "https://example.com";
const key = "public-indexnow-key";
const invoke = (urlList, origin = siteOrigin) => prepare.invoke({ input: { siteOrigin: origin, key, urlList } });

test("prepares a deduplicated POST with a verification file on the canonical host", () => {
  const page = `${siteOrigin}/guide`;
  assert.deepEqual(invoke([page, page, `${siteOrigin}/`]), {
    endpoint: "https://api.indexnow.org/indexnow",
    method: "POST",
    contentType: "application/json; charset=utf-8",
    body: { host: "example.com", key, keyLocation: `${siteOrigin}/${key}.txt`, urlList: [page, `${siteOrigin}/`] },
  }, "the payload is ready for a standards-compliant client");
});

test("refuses URLs outside the canonical HTTPS origin and fragment URLs", () => {
  for (const url of ["https://sub.example.com/guide", "http://example.com/guide", "https://example.com:8443/guide", "https://user@example.com/guide", `${siteOrigin}/guide#`]) {
    assert.throws(() => invoke([url]), /canonical origin/, `must refuse ${url}`);
  }
  assert.throws(() => invoke([`${siteOrigin}/guide`], `${siteOrigin}/preview`), /canonical HTTPS site origin/, "must refuse configuration with a path");
});
