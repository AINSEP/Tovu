import { CONTENT_TITLE_MAX_LENGTH } from "#src/features/post/title-limit";
import { adminRoutePortsWithoutEntityType } from "#src/server/inbound/admin-http/admin-request-ports";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { pageCreateRoute } from "@jini-ai/cms/admin-http/routes/pages/create";
import { pageUpdateRoute } from "@jini-ai/cms/admin-http/routes/pages/update";
import { pageDeleteRoute } from "@jini-ai/cms/admin-http/routes/pages/delete";
import { pageGetRoute } from "@jini-ai/cms/admin-http/routes/pages/get-by-id";
import { pageListRoute } from "@jini-ai/cms/admin-http/routes/pages/list";
import { pageUpdateHtmlRoute } from "@jini-ai/cms/admin-http/routes/pages/update-html";
import { pageHtmlConversionRoute } from "#src/server/inbound/admin-http/routes/pages/html-conversion";
import { renderDocBodyAsPageHtml } from "#src/server/inbound/public-http/http/site/render/content-html";
import { CONTENT_ENTRY_MAX_BODY_BYTES } from "@jini-ai/cms/admin-http/limits";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { getAdminPostByIdOrSlug, listAdminPages } from "#src/features/post/index";
import { PostNotFoundError, type PostRecord } from "@jini-ai/cms/posts/post";
import { DEFAULT_PAGE_SKELETON } from "#src/features/pages/skeleton";
import { PAGES_EDIT_HTML_PERMISSION } from "#src/features/pages/permissions";
import { PageConcurrentEditError, PageKindMismatchError, PageNotFoundError } from "@jini-ai/cms/pages/html-document-store";
import { toAdminPostResponse } from "@jini-ai/cms/admin-http/http/posts";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { ContentRouteDeps, ContentRouteRegistrar } from "./content.js";
import { rejectOversizedJsonBody } from "#src/server/inbound/shared/body-size-limit";
import {
  applyContentUpdate, contentWriteBaseDeps, contentWriteHostErrors, pageCreateInput, pageUpdateInverse, parsePageUpdateBody, postWriteErrors, trashContentEntry,
} from "./content-write-bindings.js";

/**
 * @file The admin Pages registrars (K1, RT-K1-adm-pages): `content.ts` registers them, in its own
 * order, from here.
 *
 * list, get-by-id and update-html are Jini route specs (`@jini-ai/cms/admin-http/routes/pages/*`)
 * mounted behind the admin ports; `ContentRouteDeps` is read only here, at registration, and each
 * mount builds that route's own small deps object. All three called `authorizeOrRespond`, so all
 * mount `"guarded"`, and each keeps its `sendAdminFailure` operation (and list its message) verbatim.
 * update-html keeps its 1 MiB content cap as this host's Express binding in front of the mount
 * (`bodyParsers`), since its 413 body (`"Content too large to save."`) differs from http-kit's
 * `maxBodyBytes` refusal.
 *
 * create, update and delete (w3 C1b) are specs too (`pages/{create,update,delete}`): each opts into the
 * `Idempotency-Key` header (`readHeaders`) and is authorized by the command gateway itself
 * (`content.write`), so its mount's `authorize` port is never consulted. Create and update keep the
 * same host body cap (`bodyParsers`); a DELETE carries no body.
 */

/** The one request header the content write specs read (an absent or empty one is no key). */
const IDEMPOTENCY_HEADERS = ["idempotency-key"];

export const registerAdminPageListRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const listPageResponses = async ({ workspaceId }: { workspaceId: string }) => {
    const result = await listAdminPages({ deps: { repo: deps.postRepo }, input: { workspaceId } });
    return result.posts.map(toAdminPostResponse);
  };
  mountAdminJsonRoute(
    { errors, app, spec: pageListRoute, deps: { ...adminRoutePortsWithoutEntityType({ deps }), listPageResponses } },
    { authorization: "guarded", failure: { operation: "routes/pages/list", code: "INTERNAL_ERROR", message: "Pages could not be loaded." } },
  );
};

export const registerAdminPageGetRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const getDeps = {
    ...adminRoutePortsWithoutEntityType({ deps }),
    readPage: (input: { workspaceId: string; idOrSlug: string }) => getAdminPostByIdOrSlug({ deps: { repo: deps.postRepo }, input }),
    toAdminPageResponse: ({ post }: { post: PostRecord }) => toAdminPostResponse(post),
    isPostNotFound: ({ err }: { err: unknown }) => err instanceof PostNotFoundError,
    // Read per request: fixtures (and plugin reloads) replace `deps.pluginExports` after mounting.
    pluginExports: () => deps.pluginExports,
  };
  mountAdminJsonRoute(
    { errors, app, spec: pageGetRoute, deps: getDeps },
    { authorization: "guarded", failure: { operation: "routes/pages/get-by-id", code: "INTERNAL_ERROR" } },
  );
};

/**
 * PUT a Page's bespoke-HTML body (SPEC-047/ADR-056 REQ-4). The spec carries the route's own doc
 * (separate writer of html rows, first write births the row, `pages.edit_html` authorization history);
 * the host binds the permission, the starter skeleton, the per-Page store factory and its error classes.
 */
export const registerAdminPageUpdateHtmlRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const updateHtmlDeps = {
    ...adminRoutePortsWithoutEntityType({ deps }),
    editHtmlPermission: PAGES_EDIT_HTML_PERMISSION,
    defaultPageSkeleton: DEFAULT_PAGE_SKELETON,
    pagesHtmlStore: (scope: { workspaceId: string; postId: string; actorId: string }) => deps.pagesHtmlStore(scope),
    // Read per request: fixtures (and plugin reloads) replace `deps.pluginExports` after mounting.
    pluginExports: () => deps.pluginExports,
    findPostById: (input: { workspaceId: string; id: string }) => deps.postRepo.findById(input),
    toAdminPageResponse: ({ post }: { post: PostRecord }) => toAdminPostResponse(post),
    isPageKindMismatch: ({ err }: { err: unknown }) => err instanceof PageKindMismatchError,
    isPageNotFound: ({ err }: { err: unknown }) => err instanceof PageNotFoundError,
    isPageConcurrentEdit: ({ err }: { err: unknown }) => err instanceof PageConcurrentEditError,
  };
  mountAdminJsonRoute(
    { errors, app, spec: pageUpdateHtmlRoute, deps: updateHtmlDeps },
    { bodyParsers: [rejectOversizedJsonBody({ maxBytes: CONTENT_ENTRY_MAX_BODY_BYTES })], authorization: "guarded", failure: { operation: "routes/pages/update-html", code: "INTERNAL_ERROR" } },
  );
};

/** A doc-format Page's body as HTML, read before the admin converts it (spec doc: `pageHtmlConversionRoute`). */
export const registerAdminPageHtmlConversionRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const conversionDeps = {
    ...adminRoutePortsWithoutEntityType({ deps }),
    editHtmlPermission: PAGES_EDIT_HTML_PERMISSION,
    findPostById: (input: { workspaceId: string; id: string }) => deps.postRepo.findById(input),
    docBodyAsPageHtml: renderDocBodyAsPageHtml,
  };
  mountAdminJsonRoute(
    { errors, app, spec: pageHtmlConversionRoute, deps: conversionDeps },
    { authorization: "guarded", failure: { operation: "routes/pages/html-conversion", code: "INTERNAL_ERROR" } },
  );
};

/** POST a new Page through the command gateway (spec doc: `pageCreateRoute`), behind the 1 MiB cap. */
export const registerAdminPageCreateRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: { ...pageCreateRoute, readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...contentWriteBaseDeps({ deps }), ...contentWriteHostErrors, postErrors: postWriteErrors,
    createEntry: ({ workspaceId, id, actorId, body }) => createPost({
      deps: { maxTitleLength: CONTENT_TITLE_MAX_LENGTH, reservedSegments: RESERVED_SEGMENTS, repo: deps.postRepo, clock: deps.clock, beforeSaveHook: deps.pluginBeforeSaveHook, outbox: deps.outbox },
      input: pageCreateInput({ body, workspaceId, pageId: id, actorId }),
    }),
  } }, { bodyParsers: [rejectOversizedJsonBody({ maxBytes: CONTENT_ENTRY_MAX_BODY_BYTES })], failure: { operation: "routes/pages/create", code: "INTERNAL_ERROR" } });
};

/** PUT a Page through the command gateway (spec doc: `pageUpdateRoute`), behind the 1 MiB cap. */
export const registerAdminPageUpdateRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: { ...pageUpdateRoute, readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...contentWriteBaseDeps({ deps }), ...contentWriteHostErrors, postErrors: postWriteErrors,
    updateInverse: pageUpdateInverse,
    updateEntry: ({ id, actorId, body }) => applyContentUpdate({ deps, id, actorId, body: parsePageUpdateBody({ rawBody: body }) }),
  } }, { bodyParsers: [rejectOversizedJsonBody({ maxBytes: CONTENT_ENTRY_MAX_BODY_BYTES })], failure: { operation: "routes/pages/update", code: "INTERNAL_ERROR", message: "The page could not be saved." } });
};

/** DELETE (trash) a Page through the command gateway (spec doc: `pageDeleteRoute`); no body cap. */
export const registerAdminPageDeleteRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: { ...pageDeleteRoute, readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...contentWriteBaseDeps({ deps }), ...contentWriteHostErrors, postErrors: postWriteErrors,
    trashEntry: trashContentEntry({ deps }),
  } }, { failure: { operation: "routes/pages/delete", code: "INTERNAL_ERROR" } });
};
