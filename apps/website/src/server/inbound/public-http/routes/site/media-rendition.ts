import { createPublicMediaRouteBinding } from "@jini-ai/cms/public-http/routes/site/media-serving-binding";
import { CORE_PUBLIC_TRANSFORM_NAME } from "@jini-ai/cms/media/site/bootstrap";
import { findPhoto, latestPhotoTransform, LEGACY_ORIGINAL_TRANSFORM } from "#src/platform/http/public-photo-renditions";
import { ImageSourceCorruptError, ImageTransformUnavailableError } from "@jini-ai/cms/media/node";
import { createMemberAccessResolver, resolvePostMemberAccess } from "@jini-ai/user-management/members/access-resolver";
import { parseRangeHeader } from "@jini-ai/http-kit/range";
import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import type { MediaRenditionRouteDeps, MediaRenditionRouteRegistrar } from "#src/server/inbound/admin-http/routes/media/deps";
import { readRequestCookie } from "#src/server/http/request-cookie";
import { sendMediaOriginalTrashed, writeMediaOriginalReply } from "#src/server/inbound/shared/media-original-writer";
import { MEMBER_SESSION_COOKIE } from "../../http/members.js";
import { asyncRoute } from "../../../../../platform/express/async-route.js";

/**
 * @file Public, unauthenticated media rendition serving route (ADR-027 §4
 * frozen URL contract): `GET /m/{assetId}/{transformName}.v{version}/{slug}.{ext}`.
 *
 * Single-workspace v1 (same disclosed assumption as
 * `routes/site/analytics-ingest.ts`'s `resolveWorkspaceForHost` stub): the
 * frozen URL shape has no workspace segment at all, so this route always
 * resolves against `deps.workspaceId`.
 *
 * `slug`/`ext` (the final path segment) are read only to satisfy Express's
 * routing shape — per ADR-027 §4 they are cosmetic and never participate in
 * the lookup (`resolveMediaRendition` never sees them).
 *
 * This file also owns a second, separate public route (2026-08-24, video/embed capability):
 * `GET /m/{assetId}/original` serves the source video directly. Its path has one fewer segment
 * than the rendition path, so Express can distinguish them regardless of registration order.
 * Older photo aliases enter the rendition handler and share its access and caching rules.
 */

const handlers = ({ deps, legacyNotFound = false }: { deps: MediaRenditionRouteDeps; legacyNotFound?: boolean }, _optional = {}) => createPublicMediaRouteBinding({
  readWidgets: () => {
    const repository = deps.entryRepo;
    return repository ? { repository, read: (input: { workspaceId: string }) => repository.listByWorkspace(input, { type: "widget" }) } : undefined;
  },
  deps, createHash, parseRangeHeader, errors: { ImageTransformUnavailableError, ImageSourceCorruptError },
  createMemberAccessResolver: () => createMemberAccessResolver({ deps }),
  readSessionToken: ({ request }: { request: Request }) => readRequestCookie({ request, name: MEMBER_SESSION_COOKIE }), nowIso: () => new Date().toISOString(), resolvePostMemberAccess,
  writer: {
    status: ({ response, code }: { response: Response; code: number }) => void response.status(code), set: ({ response, name, value }) => void response.set(name, value),
    // Keep the legacy two-segment 404 body; every other answer is Jini's own.
    json: ({ response, body }) => void response.json(legacyNotFound && response.statusCode === 404 ? { error: "video rendition not found" } : body),
    end: ({ response }) => void response.end(), send: ({ response, bytes }) => void response.send(Buffer.from(bytes)),
  },
  sendMediaOriginalTrashed: ({ response }) => sendMediaOriginalTrashed({ res: response }), writeMediaOriginalReply: ({ response, reply }) => writeMediaOriginalReply({ res: response, reply }),
});

type Handlers = ReturnType<typeof handlers>;
type MediaHandlerInput = Parameters<Handlers["rendition"]["handle"]>[0];

function mediaRequest({ req, res }: { req: Request; res: Response }, _optional = {}): MediaHandlerInput {
  return { request: req, response: res, params: req.params, ifNoneMatch: () => req.headers["if-none-match"], range: () => req.get("range") };
}

async function servePhotoAlias({ deps, handle, input }: {
  deps: MediaRenditionRouteDeps; handle: Handlers["rendition"]["handle"]; input: MediaHandlerInput;
}, _optional = {}): Promise<boolean> {
  const key = String(input.params.assetId ?? "");
  if (!await findPhoto({ deps, key })) return false;
  const definition = await latestPhotoTransform({ deps });
  // Resolve access inside the ordinary rendition handler before returning a copy or a validator.
  await handle({ ...input, params: { ...input.params, transformSpec: `${CORE_PUBLIC_TRANSFORM_NAME}.v${definition?.version ?? 1}` } });
  return true;
}

function photoAliasHandlers({ deps }: { deps: MediaRenditionRouteDeps }, _optional = {}) {
  const { rendition, original } = handlers({ deps });
  // Keep the legacy two-segment 404 identical for denied photos, videos and missing keys.
  const photo = handlers({ deps, legacyNotFound: true }).rendition;
  return {
    rendition: { ...rendition, route: asyncRoute({ handler: async (req, res) => {
      const input = mediaRequest({ req, res });
      if (LEGACY_ORIGINAL_TRANSFORM.test(String(input.params.transformSpec)) &&
        await servePhotoAlias({ deps, handle: rendition.handle, input })) return;
      await rendition.handle(input);
    } }) },
    original: { ...original, route: asyncRoute({ handler: async (req, res) => {
      const input = mediaRequest({ req, res });
      if (await servePhotoAlias({ deps, handle: photo.handle, input })) return;
      await original.handle(input);
    } }) },
  };
}

export const registerMediaRenditionRoute: MediaRenditionRouteRegistrar = ({ app, deps }, _options = {}) => {
  const { rendition } = photoAliasHandlers({ deps });
  app.get(rendition.path, rendition.route);
};

export const registerMediaOriginalVideoRoute: MediaRenditionRouteRegistrar = ({ app, deps }, _options = {}) => {
  const { original } = photoAliasHandlers({ deps });
  app.get(original.path, original.route);
};

/** Register both public media paths with one shared binding. */
export const registerPublicMediaRoutes: MediaRenditionRouteRegistrar = ({ app, deps }, _options = {}) => {
  const { rendition, original } = photoAliasHandlers({ deps });
  app.get(rendition.path, rendition.route);
  app.get(original.path, original.route);
};
