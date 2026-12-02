import { createPublicMediaRouteBinding } from "@jini-ai/cms/public-http/routes/site/media-serving-binding";
import { ImageSourceCorruptError, ImageTransformUnavailableError } from "@jini-ai/cms/media/node";
import { DefaultMemberAccessResolver, resolvePostMemberAccess } from "@jini-ai/user-management/members/access-resolver";
import { parseRangeHeader } from "@jini-ai/http-kit/range";
import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import type { MediaRenditionRouteDeps, MediaRenditionRouteRegistrar } from "#src/server/inbound/admin-http/routes/media/deps";
import { readRequestCookie } from "#src/server/http/request-cookie";
import { sendMediaOriginalTrashed, writeMediaOriginalReply } from "#src/server/inbound/shared/media-original-writer";
import { MEMBER_SESSION_COOKIE } from "../../http/members.js";
import { asyncRoute } from "../../../../../platform/express/async-route.js";

const handlers = ({ deps }: { deps: MediaRenditionRouteDeps }, _optional = {}) => createPublicMediaRouteBinding({
  readWidgets: () => {
    const repository = deps.entryRepo;
    return repository ? { repository, read: (input: { workspaceId: string }) => repository.listByWorkspace(input, { type: "widget" }) } : undefined;
  },
  deps, createHash, parseRangeHeader, errors: { ImageTransformUnavailableError, ImageSourceCorruptError },
  createMemberAccessResolver: () => new DefaultMemberAccessResolver({ sessions: deps.memberSessionRepo, subscriptions: deps.memberSubscriptionRepo, tiers: deps.memberTierRepo }),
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
