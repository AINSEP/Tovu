import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { createContributionRegistry } from "@jini-ai/core";
import { buildAssistantToolRegistrations, type AssistantToolContributions } from "#src/assistant/tool-registrations";
import { executeRegisteredTool } from "#src/assistant/__tests__/fixtures/execute-registered-tool";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { installFirstPartyToolContributors } from "#src/server/runtime/composition/tool-catalog-manifest";

void test("media_view_image shows a generated URL through the guarded client without importing it", async t => {
  const bytes = await sharp({ create: { width: 8, height: 4, channels: 3, background: "red" } }).png().toBuffer();
  const url = "https://images.example.test/generated/image.png?signature=fixture";
  const deps = createRouteDeps();
  let permitted = true;
  deps.authorize = async ({ permission }) => {
    assert.equal(permission, "media.read");
    return permitted ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
  };
  const send = t.mock.fn(async () => ({ status: 200, headers: {}, bodyText: "", bodyBytes: bytes, bodyTruncated: false }));
  deps.mediaImportHttpClient = { send };
  const save = t.mock.method(deps.mediaRepo, "save");
  const put = t.mock.method(deps.blobStore, "put");
  const contributions: AssistantToolContributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const registration = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { options: { contributions } })
    .find(tool => tool.descriptor.id === "media_view_image");
  assert.ok(registration, "the first-party manifest registers media_view_image");
  const result = await executeRegisteredTool({ registration, input: { url } });
  assert.equal(result.status, "completed", JSON.stringify(result));
  const image = (result.output as { content: Array<{ type: string; mimeType?: string; data?: string }> })
    .content.find(block => block.type === "image");
  assert.ok(image?.data, "the URL preview returns an image block");
  assert.equal(image.mimeType, "image/webp");
  const pixels = await sharp(Buffer.from(image.data, "base64")).removeAlpha().raw().toBuffer();
  assert.ok(pixels.readUInt8(0) > 230 && pixels.readUInt8(1) < 20, "the model receives the generated picture");
  assert.equal(send.mock.callCount(), 1);
  assert.equal(save.mock.callCount(), 0);
  assert.equal(put.mock.callCount(), 0);

  permitted = false;
  const denied = await executeRegisteredTool({ registration, input: { url } });
  assert.notEqual(denied.status, "completed");
  assert.equal(send.mock.callCount(), 1, "denied callers never fetch the URL");
});
