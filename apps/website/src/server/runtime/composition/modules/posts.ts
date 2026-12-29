import { adminRoutePortsWithoutEntityType } from "#src/server/inbound/admin-http/admin-request-ports";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { postCreateRoute } from "@jini-ai/cms/admin-http/routes/posts/create";
import { postUpdateRoute } from "@jini-ai/cms/admin-http/routes/posts/update";
import { postDeleteRoute } from "@jini-ai/cms/admin-http/routes/posts/delete";
import { postAutosaveDeleteRoute, postAutosaveGetRoute, postAutosavePutRoute, type PostAutosavePutRouteDeps } from "@jini-ai/cms/admin-http/routes/posts/autosave";
import { CONTENT_ENTRY_MAX_BODY_BYTES } from "@jini-ai/cms/admin-http/limits";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { PostNotFoundError, PostValidationError } from "@jini-ai/cms/posts/post";
import { normalizePostAuthor } from "@jini-ai/cms/posts/post-write-fields";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { ContentRouteDeps, ContentRouteRegistrar } from "./content.js";
import { rejectOversizedJsonBody } from "#src/server/inbound/shared/body-size-limit";
import {
  applyContentUpdate, contentWriteBaseDeps, contentWriteHostErrors, parsePostUpdateBody, postCreateInput, postIdLookup, postUpdateInverse, postWriteErrors, trashContentEntry,
} from "./content-write-bindings.js";

/**
 * @file The posts write registrars (K1, rt-l1-content). The autosave park, read and clear routes are
 * Jini specs (`@jini-ai/cms/admin-http/routes/posts/autosave`) mounted behind the admin ports; `RouteDeps`
 * is read only here, at registration. The autosave PUT keeps its 1 MiB cap as this host's Express
 * binding in front of the mount (`bodyParsers`): its 413 copy ("Content too large to save.") is not the
 * kit's `maxBodyBytes` refusal.
 *
 * create, update and delete (`@jini-ai/cms/admin-http/routes/posts/{create,update,delete}`) are specs too
 * (w3 C1b): each opts into the `Idempotency-Key` request header (`readHeaders`), and is authorized by
 * the command gateway itself (`content.write`), so its mount's `authorize` port is never consulted.
 * Create and update keep the same host body cap (`bodyParsers`); a DELETE carries no body.
 */

/** The one request header the content write specs read (an absent or empty one is no key). */
const IDEMPOTENCY_HEADERS = ["idempotency-key"];

/**
 * POST a new post through the command gateway (spec doc: `postCreateRoute`). `rejectOversizedJsonBody`
 * (Security review SEC-snapshot-and-post-create-2026-07-28, Finding 1) enforces api.spec.md §4's
 * documented 1 MiB route-layer body cap ahead of the handler, so an oversized request 413s before
 * `createPost`/the command gateway ever runs.
 */
export const registerAdminPostCreateRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: { ...postCreateRoute, readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...contentWriteBaseDeps({ deps }), ...contentWriteHostErrors, postErrors: postWriteErrors,
    createEntry: ({ workspaceId, id, actorId, body }) => createPost({
      deps: { reservedSegments: RESERVED_SEGMENTS, repo: deps.postRepo, clock: deps.clock, beforeSaveHook: deps.pluginBeforeSaveHook, outbox: deps.outbox, authorAccounts: deps.userRepo },
      input: postCreateInput({ body, workspaceId, postId: id, actorId }),
    }),
  } }, { bodyParsers: [rejectOversizedJsonBody({ maxBytes: CONTENT_ENTRY_MAX_BODY_BYTES })], failure: { operation: "routes/posts/create", code: "INTERNAL_ERROR" } });
};

/**
 * PUT post through the command gateway (spec doc: `postUpdateRoute`), behind the same 1 MiB cap as
 * the create, since api.spec.md §4 scopes it to the update endpoints too.
 */
export const registerAdminPostUpdateRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: { ...postUpdateRoute, readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...contentWriteBaseDeps({ deps }), ...contentWriteHostErrors, postErrors: postWriteErrors,
    findPostId: postIdLookup({ deps }),
    updateInverse: postUpdateInverse,
    updateEntry: ({ id, actorId, body }) => applyContentUpdate({ deps, id, actorId, body: parsePostUpdateBody({ rawBody: body }) }),
  } }, { bodyParsers: [rejectOversizedJsonBody({ maxBytes: CONTENT_ENTRY_MAX_BODY_BYTES })], failure: { operation: "routes/posts/update", code: "INTERNAL_ERROR", message: "The post could not be saved." } });
};

/** DELETE (trash) a post through the command gateway (spec doc: `postDeleteRoute`); no body cap. */
export const registerAdminPostDeleteRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: { ...postDeleteRoute, readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...contentWriteBaseDeps({ deps }), postErrors: postWriteErrors,
    findPostId: postIdLookup({ deps }),
    trashEntry: trashContentEntry({ deps }),
  } }, { failure: { operation: "routes/posts/delete", code: "INTERNAL_ERROR" } });
};

/** The id-or-slug lookup both autosave mounts share. `deps.postRepo` is read per request, as before. */
export function autosavePorts({ deps }: { deps: Pick<ContentRouteDeps, "workspaceId" | "authorize" | "postRepo" | "clock"> }, _options: Record<string, never> = {}) {
  return {
    ...adminRoutePortsWithoutEntityType({ deps }),
    findPostId: postIdLookup({ deps }),
    isPostNotFound: ({ err }: { err: unknown }) => err instanceof PostNotFoundError,
    normalizeAuthor: ({ author }: { author: unknown }) => normalizePostAuthor({ author }),
    isPostValidation: ({ err }: { err: unknown }) => err instanceof PostValidationError,
    // Read per request, as the hand-written route read `deps.clock`.
    nowIso: () => deps.clock.nowIso(),
    writeAutosave: (input: Parameters<PostAutosavePutRouteDeps["writeAutosave"]>[0]) => deps.postRepo.writeAutosave(input),
    readAutosave: (input: { workspaceId: string; id: string }) => deps.postRepo.readAutosave(input),
    clearAutosave: (input: { workspaceId: string; id: string }) => deps.postRepo.clearAutosave(input),
  };
}

/**
 * Standing-draft autosave on `/posts/:postId/autosave`, kind-blind for Posts and Pages: PUT (behind
 * the host's body cap, see the file doc), then GET and DELETE — the same three registrations in the
 * same order. All three were `authorizeOrRespond` (`"guarded"`); their unexpected-failure copy keys
 * and messages are copied verbatim from the hand-written `sendAdminFailure` calls.
 */
export const registerAdminPostAutosaveRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const ports = autosavePorts({ deps });
  mountAdminJsonRoute({ errors, app, spec: postAutosavePutRoute, deps: ports }, { bodyParsers: [rejectOversizedJsonBody({ maxBytes: CONTENT_ENTRY_MAX_BODY_BYTES })], authorization: "guarded", failure: { operation: "routes/posts/autosave/save", code: "INTERNAL_ERROR", message: "The post draft could not be saved." } });
  mountAdminJsonRoute({ errors, app, spec: postAutosaveGetRoute, deps: ports }, { authorization: "guarded", failure: { operation: "routes/posts/autosave/read", code: "INTERNAL_ERROR", message: "The post draft could not be loaded." } });
  mountAdminJsonRoute({ errors, app, spec: postAutosaveDeleteRoute, deps: ports }, { authorization: "guarded", failure: { operation: "routes/posts/autosave/clear", code: "INTERNAL_ERROR", message: "The post draft could not be cleared." } });
};
