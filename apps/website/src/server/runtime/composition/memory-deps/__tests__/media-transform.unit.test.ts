import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { CORE_PUBLIC_TRANSFORM_NAME } from "@jini-ai/cms/media/site/bootstrap";

import { createRouteDeps } from "../../app.js";
import { seedMemoryMediaTransform } from "../media-transform.js";

test("an in-memory boot registers the public image transform, so images can get a public URL", async () => {
  const deps = createRouteDeps();
  const query = { workspaceId: deps.workspaceId, name: CORE_PUBLIC_TRANSFORM_NAME };
  assert.equal((await deps.transformDefinitionRepo.listByName(query)).length, 0, "the hermetic composition itself stays empty");

  await seedMemoryMediaTransform({ deps });

  assert.equal((await deps.transformDefinitionRepo.listByName(query)).length, 1);
});

test("a failing transform registry is logged and does not stop the boot", async () => {
  const deps = createRouteDeps();
  const broken = new Proxy({}, { get: () => async () => { throw new Error("registry unavailable"); } });
  const failing = { ...deps, transformDefinitionRepo: broken as typeof deps.transformDefinitionRepo };

  await assert.doesNotReject(seedMemoryMediaTransform({ deps: failing }));
});
