import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { commentsGetSettingsRoute } from "@jini-ai/cms/admin-http/routes/comments/get-settings";
import { commentsModerationActionRoutes, commentsPurgeRoute } from "@jini-ai/cms/admin-http/routes/comments/moderate";
import { commentsModerationQueueRoute } from "@jini-ai/cms/admin-http/routes/comments/moderation-queue";
import { commentsPutSettingsRoute } from "@jini-ai/cms/admin-http/routes/comments/put-settings";
import type { CommentRepoPort, CommentWriteService } from "@jini-ai/cms/comments";
import { getCommentsSettings, setCommentsSettings } from "@jini-ai/cms/comments/site/settings";
import { createSettingsPrincipalLookup } from "#src/features/settings/index";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { RouteDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file ADR-046 Phase 3 (SPEC-040) — the `comments-moderation` server module (ADR-031 §6/§9
 * admin moderation queue/actions + SPEC-035 admin settings).
 *
 * Named distinctly from any future public-facing `comments.ts` module — this domain is ADMIN
 * moderation only (the queue read, the 5 moderation actions, and the settings GET/PUT), not the
 * already-shipped Comments admin FRONTEND (SPEC-036/037, unrelated UI work) and not the public
 * comment-submission route (`routes/site/comments-submit.ts`, which stays inline in `app.ts` —
 * unauthenticated site-facing surface, same reasoning as `content.ts`'s public post-get route).
 *
 * Owns the 4 registrations (moderation-queue, moderate, get-settings, put-settings) — moved here
 * verbatim from `app.ts`'s `createApp()`, same relative order. Each is a Jini route spec
 * (`@jini-ai/cms/admin-http/routes/comments/*`) mounted behind the admin ports with its own small
 * deps; the settings ledger read/write stays here and is injected as a bound function.
 */

/**
 * ADR-046 Phase 3 (SPEC-040) — narrow `RouteDeps` slice for the `comments-moderation`
 * server module (admin moderation queue/actions/settings — distinct from the already-shipped
 * Comments admin FRONTEND, SPEC-036/037, which is unrelated UI work).
 *
 * Purpose:
 * The moderation-queue/moderate registrars below (which mount the
 * `@jini-ai/cms/admin-http/routes/comments/*` specs) declare their own narrower
 * `Pick<RouteDeps, ...>` types (`AdminCommentsModerationQueueDeps`/`AdminCommentsModerateDeps`, ADR-031 §6/§9,
 * SPEC-033) — this type is a genuine union of those two plus `get-settings.ts`/`put-settings.ts`'s
 * actual field needs (read directly rather than guessed), mirroring
 * `apps/website/src/server/inbound/admin-http/routes/taxonomy/deps.ts`'s/`apps/website/src/server/inbound/admin-http/routes/content/deps.ts`'s identical narrowing
 * rationale from SPEC-034/038.
 *
 * Each field's real reader, confirmed by reading all 4 registrar files directly:
 * - `workspaceId`/`authorize`: every one of the 4 registrars (the shared 404/403 dance).
 * - `commentRepo`: `moderation-queue.ts`'s `listModerationQueue` call.
 * - `commentWriteService`: `moderate.ts`'s `applyModeration`/`purge` calls.
 * - `commentsSettingsReady`: `get-settings.ts`/`put-settings.ts`, awaited before touching the
 *   settings ledger (mirrors `seoReady`'s identical convention).
 * - `settingsRepo`: `get-settings.ts`'s `getCommentsSettings` call and `put-settings.ts`'s
 *   `setCommentsSettings` call.
 * - `clock`/`idGen`/`principalRepo`: `put-settings.ts`'s `setCommentsSettings` call only
 *   (`get-settings.ts` doesn't write, so it never needs these three).
 */
export type CommentsModerationRouteDeps = Pick<
  RouteDeps,
  | "workspaceId"
  | "authorize"
  | "commentRepo"
  | "commentWriteService"
  | "commentsSettingsReady"
  | "settingsRepo"
  | "clock"
  | "idGen"
  | "principalRepo"
>;

/** The moderation-queue registrar's deps (ADR-031 §6, SPEC-033). */
export type AdminCommentsModerationQueueDeps = Pick<RouteDeps, "workspaceId" | "authorize"> & { commentRepo: CommentRepoPort };

/** The moderation-actions registrar's deps (ADR-031 §6/§9, SPEC-033). */
export type AdminCommentsModerateDeps = Pick<RouteDeps, "workspaceId" | "authorize"> & { commentWriteService: CommentWriteService };

/** The two port fields every comments mount passes; `authorize` is read per request. */
function commentsPortDeps({ deps }: { deps: Pick<RouteDeps, "workspaceId" | "authorize"> }, _options: Record<string, never> = {}): AdminJsonRoutePortDeps {
  return { workspaceId: deps.workspaceId, authorize: (params) => deps.authorize(params) };
}

/** These routes never consulted the publishing-credential override (`authorizeDirectOrRespond`). */
const directMountOptions = (operation: string) => ({ authorization: "direct" as const, failure: { operation, code: "INTERNAL_ERROR" } });

export function registerAdminCommentsModerationQueueRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: AdminCommentsModerationQueueDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: commentsModerationQueueRoute, deps: {
    ...commentsPortDeps({ deps }),
    commentRepo: deps.commentRepo,
    // The admin surface's outward copy for a classified domain error is that error's own message.
    outwardErrorMessage: ({ error }) => error.message,
  } }, directMountOptions("routes/comments/moderation-queue"));
}

/** approve/spam/trash/restore first, then purge — the hand-written registrar's order. */
export function registerAdminCommentsModerateRoutes({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: AdminCommentsModerateDeps }, _optional: Record<string, never> = {}): void {
  const routeDeps = { ...commentsPortDeps({ deps }), commentWriteService: deps.commentWriteService };
  for (const spec of [...commentsModerationActionRoutes, commentsPurgeRoute]) {
    mountAdminJsonRoute({ errors, app, spec, deps: routeDeps }, directMountOptions("routes/comments/moderate"));
  }
}

export const registerAdminCommentsGetSettingsRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: CommentsModerationRouteDeps }, _optional: Record<string, never> = {}): void => {
  mountAdminJsonRoute({ errors, app, spec: commentsGetSettingsRoute, deps: {
    ...commentsPortDeps({ deps }),
    commentsSettingsReady: deps.commentsSettingsReady,
    getCommentsSettings: ({ workspaceId }) => getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId }),
  } }, directMountOptions("routes/comments/get-settings"));
};

export const registerAdminCommentsPutSettingsRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: CommentsModerationRouteDeps }, _optional: Record<string, never> = {}): void => {
  mountAdminJsonRoute({ errors, app, spec: commentsPutSettingsRoute, deps: {
    ...commentsPortDeps({ deps }),
    commentsSettingsReady: deps.commentsSettingsReady,
    // The admin surface's outward copy for a classified domain error is that error's own message.
    outwardErrorMessage: ({ error }) => error.message,
    setCommentsSettings: (input) => setCommentsSettings(
      { settingsRepo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, authorize: deps.authorize, principals: deps.principalRepo, createPrincipalLookup: createSettingsPrincipalLookup },
      input,
    ),
  } }, directMountOptions("routes/comments/put-settings"));
};

export function createCommentsModerationModule(deps: CommentsModerationRouteDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "comments-moderation",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAdminCommentsModerationQueueRoute({ errors, app, deps });
      registerAdminCommentsModerateRoutes({ errors, app, deps });
      registerAdminCommentsGetSettingsRoute({ errors, app, deps });
      registerAdminCommentsPutSettingsRoute({ errors, app, deps });
    },
  };
}
