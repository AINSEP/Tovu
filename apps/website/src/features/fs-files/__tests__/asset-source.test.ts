import { bindFilesCopyToolDeps } from '#src/server/runtime/composition/asset-tool-host';
import { approvalToolHandler } from '#src/contracts/core/human-confirm';
import { describeWriteBatch } from '@jini-ai/cms/fs-files/tool-registrations';
import { ASSET_SOURCE_SCHEMA } from '#src/features/asset-transfer/asset-sources';
import { buildFilesCopyAgentToolCatalog } from '@jini-ai/cms/asset-transfer/copy-tool';
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { buildFilesCopyRegistrations } from "@jini-ai/cms/asset-transfer/copy-tool";
import { assetToolHarness } from "./asset-tool-fixture.js";

const videoImport = { ports: {}, reportNote: () => assert.fail("image copies must not attempt video conversion") };
/** Owner 2026-10-27: copy tool through actual source guards, existing destination writers and cards. */
const harness = (t: TestContext, options: Omit<Parameters<typeof assetToolHarness>[1], "build" | "toolId"> = {}) => assetToolHarness(t, { ...options, build: (deps, surfaces) => buildFilesCopyRegistrations({ deps: bindFilesCopyToolDeps({ deps, videoImport }), surfaces,
    catalog: buildFilesCopyAgentToolCatalog({ sourceSchema: ASSET_SOURCE_SCHEMA, fsReadPermission: 'content.read' }),
    approval: { approvalToolHandler, describeWriteBatch: ({ batch, toolId }) => describeWriteBatch(batch, { toolId }) } }), toolId: "files_copy" });
const source = { root: "picked", path: "logo.png" };
const theme = { kind: "theme", themeId: "match", path: "assets" };

test("picked folder reads require the existing source permission", async t => {
  const h = await harness(t);
  await h.call({ sources: [source], destination: theme });
  assert.deepEqual(h.permissions, ["theme.edit", "content.read"]);
});

test("a refused source read stops the copy", async t => {
  const h = await harness(t, { allowed: permission => permission !== "content.read" });
  await assert.rejects(h.call({ sources: [source], destination: theme }));
  assert.deepEqual(h.permissions, ["theme.edit", "content.read"]);
  assert.equal(h.emitted.length, 0);
});

test("a relative path outside the picked folder is refused", async t => {
  const h = await harness(t);
  await assert.rejects(h.call({ sources: [{ ...source, path: "../outside.png" }], destination: theme }));
  assert.deepEqual(h.permissions, ["theme.edit", "content.read"]);
});
