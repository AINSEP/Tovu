import assert from "node:assert/strict";
import test from "node:test";
import type { ToolRegistration } from "@jini-ai/core";

import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";

function registration(
  { id }: { id: string },
  _optional: Record<string, never> = {},
): ToolRegistration {
  return {
    descriptor: {
      id, description: "Stale registration description.", readOnly: true, sideEffects: "none",
      inputSchema: { type: "object", properties: { stale: { type: "boolean" } } },
    },
    handler: async () => assert.fail("Publishing a descriptor must not execute its handler"),
    policy: { authorize: () => assert.fail("Publishing a descriptor must not authorize a call") },
  };
}

test("published catalog descriptors use an empty description when the catalog omits it", () => {
  const original = registration({ id: "media_view_image" });
  const entry = { inputSchema: { type: "object", properties: { assetId: { type: "string" } } } };
  const before = structuredClone(original.descriptor);

  assert.deepEqual(publishedCatalogDescriptor({ registration: original, entry }), {
    id: "media_view_image", description: "", readOnly: true, sideEffects: "none",
    inputSchema: { type: "object", properties: { assetId: { type: "string" } } },
  });
  assert.deepEqual(original.descriptor, before);
  assert.equal(Object.hasOwn(entry, "description"), false);
});

test("published viewer descriptors resolve host read references in descriptions and schema without adding items", () => {
  const original = registration({ id: "media_view_image" });
  const entry = {
    description: "Inspect {{read:media_asset}} before viewing an asset.",
    inputSchema: {
      type: "object", required: ["assetId"], additionalProperties: false,
      properties: { assetId: { type: "string", description: "Get ids from {{read:media_asset}}." } },
    },
  };
  const before = structuredClone(entry);

  assert.deepEqual(publishedCatalogDescriptor({ registration: original, entry }, {}), {
    id: "media_view_image", readOnly: true, sideEffects: "none",
    description: "Inspect content_read.media_asset before viewing an asset.",
    inputSchema: {
      type: "object", required: ["assetId"], additionalProperties: false,
      properties: { assetId: { type: "string", description: "Get ids from content_read.media_asset." } },
    },
  });
  assert.deepEqual(entry, before);
});

test("published batchable descriptors use the catalog schema and the host's per-tool item limit", () => {
  const original = registration({ id: "theme_read_file" });
  const entry = {
    description: "Read one theme file.",
    inputSchema: {
      type: "object", required: ["path"], additionalProperties: false,
      properties: { path: { type: "string" } },
    },
  };
  const before = structuredClone(entry);

  const published = publishedCatalogDescriptor({ registration: original, entry });
  const schema = published.inputSchema as {
    required?: string[]; additionalProperties: boolean;
    properties: Record<string, { type?: string; minItems?: number; maxItems?: number; description?: string }>;
  };
  assert.equal(published.id, "theme_read_file");
  assert.equal(published.readOnly, true);
  assert.equal(published.sideEffects, "none");
  assert.match(published.description ?? "", /^Read one theme file\. Batch: to do several at once, pass items: /);
  assert.equal(schema.required, undefined);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties), ["path", "items"]);
  assert.deepEqual(schema.properties.path, { type: "string" });
  assert.equal(schema.properties.items?.type, "array");
  assert.equal(schema.properties.items?.maxItems, 20);
  assert.match(schema.properties.items?.description ?? "", /Each item needs path \(inside each item\)\./);
  assert.deepEqual(entry, before);
});
