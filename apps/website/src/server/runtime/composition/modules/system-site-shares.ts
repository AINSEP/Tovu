import { adminFailureReply, sendAdminFailure } from "#src/server/inbound/shared/admin-failure";
import { rejectUnlessSessionCredential } from "#src/server/inbound/admin-http/dev-auth";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import { getPublishTrustContext } from "#src/server/inbound/admin-http/publish-trust-auth";
import { SiteShareExportFailure } from "@jini-ai/devops/backup/site/share-export-failure";
import { markRouteErrorAnswer, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { answerProvenance, stampRecordedFailure, type AnswerProvenance } from "#src/server/inbound/shared/answer-provenance";
import type { Express } from "express";
import {
  siteShareAcknowledgeRoute, siteShareArtifactDeleteRoute, siteShareCreateRoute,
  siteShareListRoute, siteShareRevokeRoute, siteShareStaticCreateRoute, siteShareStaticOptionsRoute,
  type SiteShareFailureArgs, type SiteShareRoute, type SiteShareRouteBackend, type SiteShareRouteDeps,
} from "@jini-ai/cms/admin-http/routes/system/site-shares";
import type { RouteDeps } from "#src/server/routes/types";
import { mountAdminRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import type { AdminJsonRouteMountOptions } from "#src/server/inbound/admin-http/admin-request-ports";
import { adminPublishTrustFor } from "#src/server/inbound/admin-http/admin-request-facts";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { readShareInput, readStaticShareInput, registerAdminSiteShareArtifactUploadRoute, registerAdminSiteShareDownloadRoute } from "#src/server/inbound/admin-http/routes/system/site-shares";
import { createSiteSharePasswordHandler, sendSiteShareFailure, savedKeysSameOrigin } from "@jini-ai/cms/admin-http/routes/system/site-share-password";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";
import { SHARE_FILE } from "#src/features/site-backup/share-registry";
import { SHARE_TOKEN } from "@jini-ai/devops/backup/site/share-registry";
import { receiveSiteShareArtifact } from "#src/features/site-backup/share-service";
import type { HostSiteShareBackend as SiteShareBackend } from "#src/features/site-backup/share-backend";

/**
 * @file K1 (RT-K1-adm-system-13): the admin site-share routes. Seven are Jini raw specs
 * behind the admin ports. ZIP upload, download and the saved-keys password reveal are host routes.
 * The registrar binds what the specs cannot import: the share backend, the input parsers, the
 * registry's token/file rules, the publish-trust lookup and `sendSiteShareFailure`'s copy and
 * incident reporting through the composed reporter. Wire kept from the hand-written routes
 * (`site-shares.wire.test.ts`): the step's own `NOT_FOUND` workspace refusal (`workspaceRefusal`),
 * a missing session reaching the spec's failure reply (`deferMissingPrincipal`), and the pinned order.
 */

/** The step label each spec's workspace refusal names (the hand-written routes' fixed labels). */
const STEP_BY_ROUTE = new Map<SiteShareRoute, string>([
  [siteShareListRoute, "Export history"], [siteShareCreateRoute, "Export creation"],
  [siteShareStaticOptionsRoute, "Static export options"], [siteShareStaticCreateRoute, "Static export creation"],
  [siteShareAcknowledgeRoute, "Export acknowledgement"], [siteShareRevokeRoute, "Export revocation"],
  [siteShareArtifactDeleteRoute, "Share artifact deletion"],
]);

/** `sendSiteShareFailure`'s reply, captured: the same copy, status and tracker report the hand-written
 * routes wrote, with the request facts its route-derived copy reads. `from` stands in for the response the
 * spec has not built yet, so the lifecycle's incident-or-refusal mark can be copied onto it afterwards.
 * @complexity The shared failure lifecycle. */
function siteShareFailureReply({ args, errors, from }: { args: SiteShareFailureArgs; errors: RouteErrorPorts; from: AnswerProvenance }, _optional: Record<string, never> = {}): { status: number; body: unknown } {
  const { error, step, method, path, authenticated } = args;
  let reply: { status: number; body: unknown } = { status: 500, body: undefined };
  sendSiteShareFailure({ error, deps: {
    refusal: SiteShareRefusal, exportFailure: SiteShareExportFailure,
    json: (body, status) => { reply = { status, body }; },
    failure: (error, options) => {
      reply = adminFailureReply({ res: from, error, reporter: errors.reporter }, { ...options, method, route: path, discloseDetails: authenticated });
    },
  } }, { step });
  return reply;
}

/** The registry rows behind one artifact: disabled, then its bytes deleted. @complexity O(rows). */
async function removeSiteShareArtifact({ backend, site, token, file }: { backend: SiteShareBackend; site: string; token: string; file: string }, _optional: Record<string, never> = {}): Promise<boolean> {
  const registry = backend.registry;
  const row = (await registry.list({ site })).find(row => row.token === token && row.file === file);
  if (!row) return false;
  await registry.disable({ shareId: row.shareId, site });
  await registry.deleteArtifact({ shareId: row.shareId });
  return true;
}

/** The specs' deps, built from `RouteDeps` (never passed whole). `siteShareBackend` is read per request.
 * @complexity O(1). */
function siteShareRouteDeps({ deps, errors }: { deps: RouteDeps; errors: RouteErrorPorts }, _optional: Record<string, never> = {}): SiteShareRouteDeps & { authorize: RouteDeps["authorize"] } {
  return {
    workspaceId: deps.workspaceId,
    authorize: (params) => deps.authorize(params),
    backend: () => deps.siteShareBackend as (SiteShareRouteBackend & SiteShareBackend) | undefined,
    isPublishTrusted: ({ context }: { context: OperatorPrincipalRecord }) => adminPublishTrustFor({ context }) !== null,
    readCreateInput: ({ body }) => readShareInput({ body }),
    readStaticInput: ({ body }) => ({ ...readStaticShareInput({ body }) }),
    isArtifactIdentity: ({ token, file }) => SHARE_TOKEN.test(token) && SHARE_FILE.test(file),
    invalidArtifact: () => new SiteShareRefusal({ code: "INVALID_INPUT", message: "Expected a .tovu.zip artifact with a 16-letter token and application/zip body." }),
    receiveArtifact: ({ backend, token, file, archive }: { backend: SiteShareBackend; token: string; file: string; archive: Uint8Array }) =>
      receiveSiteShareArtifact({ registry: backend.registry, site: deps.workspaceId, token, file, archive: Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength) }),
    removeArtifact: ({ backend, token, file }: { backend: SiteShareBackend; token: string; file: string }) => removeSiteShareArtifact({ backend, site: deps.workspaceId, token, file }),
    failureReply: (args) => siteShareFailureReply({ args, errors, from: answerProvenance() }),
    maxArchiveBytes: SHARE_LIMITS.maxArchiveBytes,
  };
}

/** The spec's own gate answers 503 `UNAVAILABLE` when there is no site folder or private storage: a typed
 * refusal the owner reads, not an incident, so http-kit must not replace it with its generic 500.
 * @complexity O(1). */
function refuseGateUnavailable(response: Response): Response {
  if (response.status !== 503) return response;
  return markRouteErrorAnswer({ answer: response, failure: { kind: "refusal", status: 503, error: { code: "UNAVAILABLE", message: "Site shares need a site folder and private artifact storage." } } });
}

/** Jini 0.7.43's share specs build their 5xx from the host's `failureReply` and cannot mark it, so
 * http-kit would count a second incident and swap the `SHARE_FAILED` body for its generic JSON. The spec runs
 * with a `failureReply` that remembers the lifecycle's mark, and `handle` stamps it on the answer.
 * @complexity O(1) beyond the spec's own work. */
function stampedSiteShareSpec({ spec, errors }: { spec: SiteShareRoute; errors: RouteErrorPorts }, _optional: Record<string, never> = {}): SiteShareRoute {
  const handle = stampRecordedFailure({
    handle: spec.handle,
    bind: (args, adopt) => ({ ...args, deps: { ...args.deps, failureReply: (failed) => {
      const from = answerProvenance();
      adopt(from);
      return siteShareFailureReply({ args: failed, errors, from });
    } } }),
  }, { unrecorded: refuseGateUnavailable });
  return { ...spec, handle };
}

/** One spec behind the admin ports, with its step's own workspace refusal. @complexity O(1). */
function mountSiteShareRoute({ errors, app, spec, routeDeps }: { errors: RouteErrorPorts; app: Express; spec: SiteShareRoute; routeDeps: ReturnType<typeof siteShareRouteDeps> }, _optional: Record<string, never> = {}): void {
  const step = STEP_BY_ROUTE.get(spec);
  const mount: AdminJsonRouteMountOptions = {
    workspaceRefusal: () => ({ status: 404, body: { code: "NOT_FOUND", message: `${step} failed: this workspace is not available.` } }),
    // A missing session reached the hand-written gate's authorization, whose failure took the step's copy.
    deferMissingPrincipal: true,
  };
  mountAdminRawRoute({ errors, app, spec: stampedSiteShareSpec({ spec, errors }), deps: routeDeps }, mount);
}

/** Authenticated management and ZIP-only download. Mounted under the existing admin session gate. */
export function registerAdminSiteShareRoutes(required: { errors: RouteErrorPorts; app: Express; deps: RouteDeps }, _optional: Record<string, never> = {}): void {
  const { app, deps } = required;
  const routeDeps = siteShareRouteDeps({ deps, errors: required.errors });
  for (const spec of [siteShareListRoute, siteShareCreateRoute, siteShareStaticOptionsRoute, siteShareStaticCreateRoute]) mountSiteShareRoute({ errors: required.errors, app, spec, routeDeps });
  const passwordHandler = createSiteSharePasswordHandler({ readBackend: () => deps.siteShareBackend });
  app.post("/api/admin/v1/workspaces/:workspaceId/site-shares/:shareId/password", (req, res) => passwordHandler({
    owner: {
      noStore: () => res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }),
      foreignWorkspace: () => String(req.params.workspaceId) !== deps.workspaceId,
      requireSession: () => rejectUnlessSessionCredential({ res, message: "Use the site owner's signed-in browser for saved keys.", permission: "site-backup.push" }),
      publishTrustContext: () => getPublishTrustContext(res), principalId: () => getAuthedPrincipal(res).id,
      ownerPrincipalId: () => deps.ownerPrincipalId,
      sameOrigin: () => savedKeysSameOrigin({ origin: req.get("origin"), host: req.get("host"), fetchSite: req.get("sec-fetch-site"), protocol: req.protocol }),
      json: (body, status) => res.status(status).json(body),
      ownerMessage: "Saved keys access requires the site owner’s signed-in browser on this Tovu site.",
    },
    principalId: () => getAuthedPrincipal(res).id, shareId: () => String(req.params.shareId),
    json: (body, status) => res.status(status).json(body),
    failure: (error, options) => sendSiteShareFailure({ error, deps: {
      refusal: SiteShareRefusal, exportFailure: SiteShareExportFailure,
      json: (body, status) => res.status(status).json(body),
      failure: (error, options) => sendAdminFailure({ res, error, reporter: required.errors.reporter }, options),
    } }, options),
  }));
  mountSiteShareRoute({ errors: required.errors, app, spec: siteShareAcknowledgeRoute, routeDeps });
  registerAdminSiteShareDownloadRoute({ app, deps });
  mountSiteShareRoute({ errors: required.errors, app, spec: siteShareRevokeRoute, routeDeps });
  registerAdminSiteShareArtifactUploadRoute({ app, deps });
  mountSiteShareRoute({ errors: required.errors, app, spec: siteShareArtifactDeleteRoute, routeDeps });
}
