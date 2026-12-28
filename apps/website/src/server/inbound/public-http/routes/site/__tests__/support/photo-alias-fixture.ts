import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";

import express from "express";
import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryBlobStore, InMemoryImageTransformer,
  InMemoryTransformDefinitionRepo, InMemoryVersionedMediaRepo, registerTransform, trashMedia, uploadMedia } from "@jini-ai/cms/media";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";

import { trashAwareEntryRepo } from "#src/features/entries/__tests__/support/trash-aware-entry-repo";
import { InMemoryPostRepo } from "#src/features/post/repo.memory";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import type { MediaRenditionRouteDeps } from "#src/server/inbound/admin-http/routes/media/deps";

import { registerMediaOriginalVideoRoute, registerMediaRenditionRoute, registerPublicMediaRoutes } from "../../media-rendition.js";

export const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
export const MP4 = new TextEncoder().encode("\0\0\0\0ftypisomclip");

/** The public media routes over in-memory stores, with the site's optional stores chosen by the caller. */
export async function photoAliasSite(t: TestContext, { publicTransform = true, contentStore = true, separately = false }: {
  publicTransform?: boolean; contentStore?: boolean; separately?: boolean;
} = {}) {
  const mediaAccessEvidence = createMediaAccessEvidence();
  const deps = {
    workspaceId: "workspace", mediaAccessEvidence, createHash, idGen: { newId: randomUUID },
    clock: { nowMs: () => 1_800_000_000_000, nowIso: () => new Date(1_800_000_000_000).toISOString() },
    mediaRepo: new InMemoryVersionedMediaRepo({}), assetBlobRepo: new InMemoryAssetBlobRepo({}),
    assetRenditionRepo: new InMemoryAssetRenditionRepo({}), transformDefinitionRepo: new InMemoryTransformDefinitionRepo({}),
    blobStore: new InMemoryBlobStore(), imageTransformer: new InMemoryImageTransformer(),
    postRepo: new InMemoryPostRepo({}, { mediaAccessEvidence }),
    entryRepo: contentStore ? trashAwareEntryRepo({ mediaAccessEvidence }) : undefined,
  };
  if (publicTransform) {
    await registerTransform({ deps: { ...deps, transformRepo: deps.transformDefinitionRepo },
      input: { workspaceId: deps.workspaceId, name: "public", params: { format: "webp" }, owner: "core" } });
  }
  const app = express();
  const registrars = separately ? [registerMediaRenditionRoute, registerMediaOriginalVideoRoute] : [registerPublicMediaRoutes];
  for (const register of registrars) register({ app, deps: deps as unknown as MediaRenditionRouteDeps });
  const baseUrl = await startTestServer(app, t);
  const upload = async (bytes: Uint8Array, filename: string, contentType: string) => (await uploadMedia({
    deps: { ...deps, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo },
    input: { workspaceId: deps.workspaceId, bytes, filename, contentType, createdByPrincipal: "owner" },
  })).media;
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${baseUrl}${path}`, { headers });
  const trash = (id: string) => trashMedia({ deps, input: { workspaceId: deps.workspaceId, id } });
  return { upload, get, trash };
}

export async function assertNotFound(response: Response, error: string) {
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error });
}
