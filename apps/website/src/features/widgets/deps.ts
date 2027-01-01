import { resolveMediaCaptionsTrack } from "@jini-ai/cms/media/site/public-path";
import { findPublishedPostBySlug, createPublicPostReader, findPublishedPostById } from "@jini-ai/cms/posts/post-read";
import { PostVersionConflictError, PostNotFoundError } from "@jini-ai/cms/posts/post";
import type { ForgetRemovedPostFn } from "@jini-ai/cms/widgets";
import type { PostRecord, PostRepoPort } from "@jini-ai/cms/posts/post";
import type { BeforeSaveHookPort } from "@jini-ai/cms/posts/post-before-save";
import { isTrashed } from "@jini-ai/core/contracts/site/soft-delete";
/**
 * @file One shared composer for the deps bag every widgets write-path function needs
 * (`Jini/packages/cms/src/widgets/write-service.ts`/`Jini/packages/cms/src/widgets/embed-service.ts`/`Jini/packages/cms/src/widgets/region-area-service.ts`).
 *
 * Replaces what used to be ~11 independently hand-built copies of this same object: 9 admin HTTP
 * routes under `server/routes/admin/widgets/` plus two separately-written, identically-named
 * `widgetsDeps()` helpers (`tool-registrations.ts`'s AI-tool surface and this same directory's own
 * `agent-tools.ts` AI-gateway surface) — see `ADS-memory/.local-artifacts/agent-reports/
 * 20260803-jini-outbox-contract.md` and `20260803-widget-delete-outbox-bug.md` for why that mattered:
 * every one of those ~11 call sites independently forgot to bridge the raw infra `outbox` port into
 * the narrower one `createEntry`/`updateEntry` declare locally (`Jini packages/cms/src/entries/repo.memory.ts`'s
 * own header documents that bridge, `toEntryOutbox`), so every widget create/update/trash/purge threw
 * `NOT NULL constraint failed: outbox_events.id` against the real SQLite outbox — invisible against
 * the in-memory test double, which silently accepts any shape. `entries`/`content-types`/`taxonomy`
 * each compose their own deps bag in exactly ONE place; widgets never had for its own reason. This
 * file is that one place. One composer means a future fix (or a future new dependency this bag
 * needs) lands once, not on however many call sites happen to exist that day.
 *
 * Deliberately does NOT wrap `outbox` — it stays the raw, full-`DomainEvent` port here, exactly as
 * received from the route/tool layer. Bridging happens inside each domain function, at its own
 * chokepoint call (`toEntryOutbox` for `createEntry`/`updateEntry`, `toContentTypeOutbox` for
 * `registerContentType` via `Jini/packages/cms/src/widgets/entry-payload.ts`'s content-type seeding) — a single widgets function
 * can reach more than one chokepoint needing a DIFFERENT bridge (`createWidgetInstance` calls
 * `createEntry` directly AND, via `ensureWidgetContentTypesRegistered`, `registerContentType`), so
 * pre-wrapping here would either pick the wrong bridge for one of them or require this composer to
 * know about call sites it has no business knowing about.
 *
 * Declared structurally (matching the discipline `tool-registrations.ts` already established for its
 * now-retired tool-deps alias) rather than importing `server/routes/types`'s `RouteDeps` —
 * keeps this module free of a back-edge into the composition root. `RouteDeps` already carries every
 * field this shape needs, so every existing caller passes its own deps object straight through
 * unchanged.
 */
import type { Clock } from "@jini-ai/core/primitives";
import type { EntryRefsRepoPort } from "@jini-ai/cms/widgets";
import type { AuthorizeFn, ChangeSetRepoPort, OutboxPort } from "@jini-ai/core/contracts/events";
import { registerContentType } from "#src/features/content-types/write-service";
import { ContentTypeAlreadyExistsError, NoopContentTypeIndexProvisioner, toContentTypeOutbox, type ContentTypeRepoPort } from "@jini-ai/cms/content-types";
import { createEntry, importEntry, updateEntry, toEntryOutbox, VersionConflictError, type EntryListPort, type EntryRepoPort } from "@jini-ai/cms/entries";
import { findMediaByIdOrSlug, getLatestTransformDefinition } from "@jini-ai/cms/media";
import { CORE_PUBLIC_TRANSFORM_NAME } from "@jini-ai/cms/media/site/bootstrap";
import { BLOCK_PREFIX, blockHtml } from "./reusable-blocks.js";
import { parseWidgetInstancePayload, extractEntryRefs } from "@jini-ai/cms/widgets";
import { toSlug } from "@jini-ai/cms/html/site/slug";
import { getEntryLockState, type WidgetHostPorts } from "@jini-ai/cms/widgets";
import type { RemoveWidgetFn, WidgetRegionBindingRepoPort } from "@jini-ai/cms/widgets";

/** The exact slice of a route/tool layer's own deps bag this domain's write-path needs. */
export interface WidgetsRouteDeps {
  authorize: AuthorizeFn;
  workspaceId: string;
  /** Keep the kernel clock intact so every composed write-path dependency retains `nowMs`. */
  clock: Clock;
  idGen: { newId(): string };
  outbox: OutboxPort;
  entryRepo: EntryRepoPort & EntryListPort;
  contentTypeRepo: ContentTypeRepoPort;
  entryRefsRepo: EntryRefsRepoPort;
  widgetBindingRepo: WidgetRegionBindingRepoPort;
  /** REQ-44 — a post/page embed host writes through the same chokepoint the live editor uses. */
  postRepo: PostRepoPort;
  /** Required by `restorePostForward`, which `Jini/packages/cms/src/widgets/embed-service.ts`'s `rollback` calls — see
   *  {@link import("@jini-ai/cms/widgets").EmbedServiceDeps.forgetRemovedPost}. */
  forgetRemovedPost: ForgetRemovedPostFn;
  changeSets: ChangeSetRepoPort;
  pluginBeforeSaveHook: BeforeSaveHookPort;
  /** Moves a widget to the Trash — `bindRemoveEntity(trash, "widget")` at composition. */
  removeWidget: RemoveWidgetFn;
  /** A14 — the live editor's post write chokepoints, bound by the host composer (never imported here). */
  widgetPostWrites: WidgetPostWrites;
}

type HostPostOps = WidgetHostPorts["posts"];
type UpdateArgs = Parameters<HostPostOps["updatePost"]>[0];
type RestoreArgs = Parameters<HostPostOps["restorePostForward"]>[0];
/** The full host repo the live editor's chokepoints write through (the Jini view carries reads only). */
type WithFullRepo<D> = Omit<D, "repo"> & { repo: PostRepoPort };

/**
 * `features/post`'s `updatePost`/`restorePostForward`, injected at the composition root so this
 * feature never imports another feature's implementation. Shaped as the raw chokepoints take their
 * args — the full host repo and the host `PostRecord` — and adapted to `WidgetHostPorts.posts` below.
 */
export interface WidgetPostWrites {
  updatePost(required: { deps: WithFullRepo<UpdateArgs["deps"]>; input: UpdateArgs["input"] }, optional?: Record<string, never>): ReturnType<HostPostOps["updatePost"]>;
  restorePostForward(required: {
    deps: WithFullRepo<RestoreArgs["deps"]>; input: Omit<RestoreArgs["input"], "prior"> & { prior: PostRecord };
  }, optional?: Record<string, never>): Promise<unknown>;
}

/** Plain-words refusal for a read-only binding: a write here is a wiring bug and must never no-op. */
function refuseReadOnlyPostWrite(): never {
  throw new Error("This widget host binding is read-only: it can render embeds but cannot update or restore a post. Embed edits go through buildWidgetsDeps with the host's post writes.");
}

/** For publish/render/resolver callers, which only ever use the post FIND methods. */
export const READ_ONLY_WIDGET_POST_WRITES: WidgetPostWrites = {
  updatePost: async () => refuseReadOnlyPostWrite(),
  restorePostForward: async () => refuseReadOnlyPostWrite(),
};

// The widget service has already bound the workspace outbox. Preserve its request intact.
type EntryUpdate = WidgetHostPorts["entries"]["updateEntry"];
function validateBlockUpdates(write: EntryUpdate): EntryUpdate {
  return async (request, options) => {
    const { input, deps } = request;
    if (input.fieldsJson) {
      const current = await deps.entryRepo.findById({ workspaceId: input.workspaceId, id: input.id });
      if (current?.type === "widget" && current.slug.startsWith(BLOCK_PREFIX)) {
        const { config } = parseWidgetInstancePayload({ fieldsJson: input.fieldsJson });
        blockHtml(config.mode === "html" ? config.html : undefined);
      }
    }
    return write(request, options);
  };
}

/**
 * Binds A6's host operations to their existing owners. Post writes capture the full host repo;
 * the Jini read view must never be spread into a replacement for its prototype methods.
 * Without a captured repo (read-only render/entry fixtures), the supplied repo is still the same
 * full host instance. The assertions below widen only its TypeScript view, never its runtime data.
 * @complexity O(1) construction; callbacks retain the owning operation's cost and error contract.
 */
export function buildWidgetHostPorts(required: { postRepo?: PostRepoPort; postWrites: WidgetPostWrites }, _optional: Record<string, never> = {}): WidgetHostPorts {
  return {
    entries: {
      createEntry, importEntry, toEntryOutbox,
      updateEntry: validateBlockUpdates(updateEntry),
      isVersionConflict: (error) => error instanceof VersionConflictError,
    },
    contentTypes: {
      registerContentType, toContentTypeOutbox,
      createIndexProvisioner: () => new NoopContentTypeIndexProvisioner(),
      alreadyExists: (error) => error instanceof ContentTypeAlreadyExistsError ? { tombstoned: error.tombstoned } : null,
    },
    posts: {
      isTrashed,
      isVersionConflict: (error): error is PostVersionConflictError => error instanceof PostVersionConflictError,
      isNotFound: (error) => error instanceof PostNotFoundError,
      updatePost: ({ deps, input }, optional = {}) => required.postWrites.updatePost({
        deps: { ...deps, repo: required.postRepo ?? deps.repo as PostRepoPort }, input,
      }, optional),
      restorePostForward: ({ deps, input }, optional = {}) => required.postWrites.restorePostForward({
        deps: { ...deps, repo: required.postRepo ?? deps.repo as PostRepoPort },
        input: { ...input, prior: input.prior as PostRecord },
      }, optional),
      findPublishedPostById: ({ deps, input }, optional = {}) => findPublishedPostById({
        deps: { repo: required.postRepo ?? deps.repo as PostRepoPort }, input,
      }, optional),
      findPublishedPostBySlug: ({ deps, input }, optional = {}) => findPublishedPostBySlug({
        deps: { repo: required.postRepo ?? deps.repo as PostRepoPort }, input,
      }, optional),
    },
    // G7-9: binds the captions resolver stage so a captioned video/audio embed renders its `<track>`.
    media: { findMediaByIdOrSlug, getLatestTransformDefinition, publicTransformName: CORE_PUBLIC_TRANSFORM_NAME, resolveMediaCaptionsTrack },
    entryRefs: { extract: extractEntryRefs },
    slugify: (text) => toSlug({ text }),
  };
}

/** Shared dependency bag for `Jini/packages/cms/src/widgets/write-service.ts`/`Jini/packages/cms/src/widgets/embed-service.ts` calls — every one of them takes this identical shape. */
export function buildWidgetsDeps(routeDeps: WidgetsRouteDeps, _optional: Record<string, never> = {}) {
  const deps = {
    entryLocks: getEntryLockState({ owner: routeDeps.entryRepo }),
    entryRepo: routeDeps.entryRepo,
    contentTypeRepo: routeDeps.contentTypeRepo,
    entryRefsRepo: routeDeps.entryRefsRepo,
    postRepo: createPublicPostReader({ repo: routeDeps.postRepo }),
    forgetRemovedPost: routeDeps.forgetRemovedPost,
    changeSets: routeDeps.changeSets,
    beforeSaveHook: routeDeps.pluginBeforeSaveHook,
    clock: routeDeps.clock,
    ids: routeDeps.idGen,
    authorize: routeDeps.authorize,
    outbox: routeDeps.outbox,
    remove: routeDeps.removeWidget,
  };
  // Preserve the established enumerable deps shape (deps.unit.test.ts) while passing A6's new
  // host seam directly. The host is wiring, not a route/tool payload or a repository snapshot.
  return Object.defineProperty(deps, "host", { value: buildWidgetHostPorts({ postRepo: routeDeps.postRepo, postWrites: routeDeps.widgetPostWrites }, {}) }) as typeof deps & { host: WidgetHostPorts };
}

/** `Jini/packages/cms/src/widgets/region-area-service.ts` calls additionally need `bindingRepo` — same base shape, one extra field. */
export function buildWidgetsRegionDeps(routeDeps: WidgetsRouteDeps, _optional: Record<string, never> = {}) {
  const base = buildWidgetsDeps(routeDeps, {});
  const deps = { ...base, bindingRepo: routeDeps.widgetBindingRepo };
  return Object.defineProperty(deps, "host", { value: base.host }) as typeof deps;
}
