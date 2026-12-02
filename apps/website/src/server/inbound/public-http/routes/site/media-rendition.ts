import { createPublicMediaRouteBinding } from "@jini-ai/cms/public-http/routes/site/media-serving-binding";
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
 */

const handlers = ({ deps }: { deps: MediaRenditionRouteDeps }, _optional = {}) => createPublicMediaRouteBinding({
  readWidgets: () => {
    const repository = deps.entryRepo;
    return repository ? { repository, read: (input: { workspaceId: string }) => repository.listByWorkspace(input, { type: "widget" }) } : undefined;
  },
  deps, createHash, parseRangeHeader, errors: { ImageTransformUnavailableError, ImageSourceCorruptError },
  createMemberAccessResolver: () => createMemberAccessResolver({ deps }),
  readSessionToken: ({ request }: { request: Request }) => readRequestCookie({ request, name: MEMBER_SESSION_COOKIE }), nowIso: () => new Date().toISOString(), resolvePostMemberAccess,
  writer: {
    status: ({ response, code }: { response: Response; code: number }) => void response.status(code), set: ({ response, name, value }) => void response.set(name, value),
    json: ({ response, body }) => void response.json(body), end: ({ response }) => void response.end(), send: ({ response, bytes }) => void response.send(Buffer.from(bytes)),
  },
  sendMediaOriginalTrashed: ({ response }) => sendMediaOriginalTrashed({ res: response }), writeMediaOriginalReply: ({ response, reply }) => writeMediaOriginalReply({ res: response, reply }),
});

export const registerMediaRenditionRoute: MediaRenditionRouteRegistrar = ({ app, deps }, _options = {}) =>
  (({ rendition }) => void app.get(rendition.path, asyncRoute({ handler: (req, res) => rendition.handle({ request: req, response: res, params: req.params,
    ifNoneMatch: () => req.headers['if-none-match'], range: () => req.get('range') }) })))(handlers({ deps }));
export const registerMediaOriginalVideoRoute: MediaRenditionRouteRegistrar = ({ app, deps }, _options = {}) =>
  (({ original }) => void app.get(original.path, (req, res) => original.handle({ request: req, response: res, params: req.params,
    ifNoneMatch: () => req.headers['if-none-match'], range: () => req.get('range') })))(handlers({ deps }));

/** Register both public media paths with one shared binding. */
export const registerPublicMediaRoutes: MediaRenditionRouteRegistrar = ({ app, deps }, _options = {}) => {
  const { rendition, original } = handlers({ deps });
  app.get(rendition.path, asyncRoute({ handler: (req, res) => rendition.handle({ request: req, response: res, params: req.params,
    ifNoneMatch: () => req.headers["if-none-match"], range: () => req.get("range") }) }));
  app.get(original.path, (req, res) => original.handle({ request: req, response: res, params: req.params,
    ifNoneMatch: () => req.headers["if-none-match"], range: () => req.get("range") }));
};
