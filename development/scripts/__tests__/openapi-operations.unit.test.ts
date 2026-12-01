import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { buildUrl, loadOpenApiOperations } from "../lib/openapi-operations.js";

function fragments({ t, documents }: { t: TestContext; documents: Record<string, unknown> }, _optional: Record<string, never> = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "openapi-operations-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [file, document] of Object.entries(documents)) {
    writeFileSync(path.join(directory, file), JSON.stringify(document));
  }
  return directory;
}

test("operations resolve local responses and apply operation auth overrides without losing path metadata", t => {
  const directory = fragments({ t, documents: {
    "b.yaml": { paths: { "/health": { get: { responses: { 503: { description: "Unavailable" } } } } } },
    "ignored.json": { paths: { "/ignored": { get: {} } } },
    "a.yaml": {
      security: [{ cookie: [] }], components: { responses: { Created: { description: "Created without secrets" } } },
      paths: { "/sites/{siteId}/items/{itemId}": {
        get: { operationId: "get_item", tags: ["items"], responses: { 404: {}, 204: {}, 200: { $ref: "#/components/responses/Created" } } },
        post: { security: [], requestBody: { required: true }, responses: { 201: { description: "Saved" } } },
        put: { security: [{ token: [] }] },
        head: { operationId: "unsupported" },
      } },
    },
  } });
  const operations = loadOpenApiOperations(directory);
  assert.deepEqual(operations, [
    { file: "a.yaml", method: "get", urlTemplate: "/sites/{siteId}/items/{itemId}", pathParams: ["siteId", "itemId"],
      operationId: "get_item", tags: ["items"], statusCodes: ["200", "204", "404"], requiresAuth: true,
      requestBodyRequired: false, successResponse: { status: "200", description: "Created without secrets" } },
    { file: "a.yaml", method: "post", urlTemplate: "/sites/{siteId}/items/{itemId}", pathParams: ["siteId", "itemId"],
      operationId: "post_/sites/{siteId}/items/{itemId}", tags: [], statusCodes: ["201"], requiresAuth: false,
      requestBodyRequired: true, successResponse: { status: "201", description: "Saved" } },
    { file: "a.yaml", method: "put", urlTemplate: "/sites/{siteId}/items/{itemId}", pathParams: ["siteId", "itemId"],
      operationId: "put_/sites/{siteId}/items/{itemId}", tags: [], statusCodes: [], requiresAuth: true,
      requestBodyRequired: false, successResponse: undefined },
    { file: "b.yaml", method: "get", urlTemplate: "/health", pathParams: [], operationId: "get_/health", tags: [],
      statusCodes: ["503"], requiresAuth: false, requestBodyRequired: false, successResponse: undefined },
  ]);
});

test("empty fragments and null path items contribute no operations", t => {
  const directory = fragments({ t, documents: {
    "null.yaml": null, "empty.yaml": {}, "paths.yaml": { security: [], paths: { "/absent": null } },
  } });
  assert.deepEqual(loadOpenApiOperations(directory), []);
});

test("response descriptions degrade to empty text for null, broken refs and non-string descriptions", t => {
  const responses = [null, { $ref: "#/missing/deeper/response" }, { description: 17 }, { $ref: "#/components/responses/Numeric" }];
  const directory = fragments({ t, documents: { "fallback.yaml": {
    components: { responses: { Numeric: { description: false } } }, security: "invalid",
    paths: Object.fromEntries(responses.map((response, i) => [`/case-${i}`, { patch: {
      operationId: 42, tags: "invalid", security: "invalid", requestBody: { required: "true" }, responses: { 202: response },
    } }])),
  } } });
  const operations = loadOpenApiOperations(directory);
  assert.equal(operations.length, 4);
  assert.deepEqual(operations.map(op => ({ id: op.operationId, tags: op.tags, auth: op.requiresAuth, body: op.requestBodyRequired, success: op.successResponse })),
    [0, 1, 2, 3].map(i => ({ id: `patch_/case-${i}`, tags: [], auth: false, body: false, success: { status: "202", description: "" } })));
});

test("probe URLs encode values, preserve explicit empty values and replace every repeated placeholder", t => {
  const directory = fragments({ t, documents: { "url.yaml": { paths: { "/{site}/{site}/{empty}/{missing}": { delete: {} } } } } });
  const [operation] = loadOpenApiOperations(directory);
  assert.ok(operation, "the delete operation supplies the URL contract");
  assert.equal(buildUrl(operation, { site: "a/b &c", empty: "" }), "/a%2Fb%20%26c/a%2Fb%20%26c//placeholder");
});
