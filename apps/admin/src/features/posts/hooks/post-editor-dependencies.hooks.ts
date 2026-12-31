import type { Clock } from "@jini-ai/core/primitives";
import { getAdminDraftIdentity } from "@jini-ai/admin/shell/lib/admin-draft-identity";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import { mediaApi } from "@/features/media/api/media-api";
import type { AdminThemeSummary, PresentationSettings } from "@/features/themes/api/themes-api.types";
import { themesApi } from "@/features/themes/api/themes-api";
import type { AdminPostCreateInput, AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { postsApi } from "@/features/posts/posts-host-ports";
import { ApiError } from "@/lib/admin-http/request";
import { postSlugForTitle, POST_VERSION_CONFLICT_CODE } from "@jini-ai/cms/react/posts/post-editor-rules";
import type { StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot } from "@/hooks/use-standing-draft-autosave.hooks";
import type { PostEditorPort as CorePostEditorPort } from "@jini-ai/core/contracts/site/content-editor-ports";

export type PostEditorPort = CorePostEditorPort<AdminPost, AdminPostCreateInput, {
  settings: PresentationSettings;
  availableThemes: AdminThemeSummary[];
  activeThemeTemplates: string[];
  activeThemeStaticPageIds: string[];
}, StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot>;

/**
 * @file The only place `use-post-editor.hooks.ts` reaches `lib/api` — see `post-editor-port.hooks.ts`
 * for why the split exists.
 */

/** The live implementation, as a module-level singleton — matches `integrations/jini-admin/redirects-ports.ts`'s `redirectsHostPorts`. */
export const defaultPostEditorPort: PostEditorPort = {
  getPost: ({ id }, _optional = {}) => postsApi.getPost({ id }),
  createPost: (input, options = {}) => postsApi.createPost(input, options),
  getPresentation: () => themesApi.getPresentation({ kind: "post" }),
  updatePost: ({ target, patch }, _optional = {}) => postsApi.updatePost(target, { options: patch }),
  deletePost: ({ id }, _optional = {}) => postsApi.deletePost({ id }),
  listPosts: () => postsApi.listPosts(),
  uploadMedia: (input, _optional = {}) => mediaApi.uploadMedia(input),
  templatePreviewUrl: ({ id, templateChoice }, _optional = {}) => postsApi.templatePreviewUrl({ id, templateChoice }),
  putAutosave: ({ id, draft }, options = {}) => postsApi.putAutosave({ id, draft }, options),
  getBackupPrincipalId: () => getAdminDraftIdentity(),
  getAutosave: ({ id }, _optional = {}) => postsApi.getAutosave({ id }),
  discardAutosave: ({ id }, _optional = {}) => postsApi.discardAutosave({ id }),
};

/** The featured/cover image preview's resized URL — `usePostFeaturedImage`'s `renditionUrl` seam. */
export const defaultFeaturedImageRenditionUrl = ({ id }: { id: string }, _optional = {}): string => mediaApi.mediaPreviewRenditionUrl({ id });

/** Seed state for {@link createFakePostEditorPort}. */
interface FakePostEditorPortOptions {
  post?: AdminPost;
  presentation?: {
    settings?: Partial<PresentationSettings>;
    availableThemes?: AdminThemeSummary[];
    activeThemeTemplates?: string[];
    activeThemeStaticPageIds?: string[];
  };
  /** Rejects `getPost` with this message instead of resolving — the load-failure path. */
  getPostError?: string;
  /** Rejects `updatePost` with this message instead of resolving — the save-failure path. */
  updatePostError?: string;
  /** Rejects `deletePost` with this message instead of resolving — the delete-failure path. */
  deletePostError?: string;
  /** Mention feature's picker list — defaults to `[]` (no other posts to mention), same
   *  "explicit seed, safe empty default" shape every other array/list field on this options type
   *  already follows. */
  mentionablePosts?: AdminPost[];
  /** File-handler feature (2026-08-12) — the `AdminMedia` `uploadMedia` resolves with; defaults to
   *  {@link DEFAULT_MEDIA}. */
  uploadMediaResult?: AdminMedia;
  /** Rejects `uploadMedia` with this message instead of resolving — the upload-failure path. */
  uploadMediaError?: string;
  /** Seeds a standing draft as though a previous session had already parked one — the recovery-
   *  banner test seam. Absent/`undefined` means "nothing to recover", the common case. */
  autosave?: StandingDraftAutosaveSnapshot;
}

const DEFAULT_POST: AdminPost = {
  id: "fake-post-1",
  workspaceId: "fake-ws",
  kind: "post",
  title: "Fake Post",
  slug: "fake-post",
  bodyJson: { type: "doc", content: [{ type: "paragraph" }] },
  bodyFormat: "doc",
  status: "draft",
  templateChoice: null,
  overridesThemePage: false,
  updatedAt: new Date(0).toISOString(),
  version: 1,
};

/** {@link FakePostEditorPortOptions.uploadMediaResult}'s own default — an arbitrary but complete
 *  `AdminMedia`, same "every field present, satisfies the real interface" bar {@link DEFAULT_POST}
 *  sets for itself. */
const DEFAULT_MEDIA: AdminMedia = {
  id: "fake-media-1",
  workspaceId: "fake-ws",
  title: "fake-upload.png",
  slug: "fake-upload-png",
  alt: "",
  caption: "",
  credit: "",
  sha256: "fake-sha256",
  status: "active",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  version: 1,
  width: null,
  height: null,
  cssClass: null,
  htmlAttributes: null,
  contentType: "image/png",
  publicUrl: null,
};


/** The real route's optimistic-concurrency guard: a send that names a version other than the stored one is a 409. */
function assertExpectedVersion(
  { expectedVersion, post }: { expectedVersion: number | undefined; post: { id: string; version: number } }, _optional = {},
): void {
  if (expectedVersion === undefined || expectedVersion === post.version) return;
  throw new ApiError(
    { message: `post '${post.id}' was modified by another save (expected version ${expectedVersion}, current version ${post.version})`,
    status: 409 },
    { code: POST_VERSION_CONFLICT_CODE,
    body: { details: { expectedVersion, currentVersion: post.version } } }
  );
}

/**
 * An in-memory {@link PostEditorPort} for tests — the fake that lets a test describe "this post is
 * loaded, published, with these theme templates" directly instead of stubbing global `fetch` or a
 * `FetchQueryProvider` (this hook does not use `lib/fetch-query` at all — see its own file header —
 * so unlike `createFakeRedirectsPort`, no query/mutation wiring sits between this fake and the hook).
 * Shipped alongside the real binding per the pattern's "every port gets a fake" rule.
 *
 * `updatePost`/`deletePost` mutate the fake's own stored `post` so a test can chain a save/delete and
 * then assert the NEXT `getPost` (or a later assertion against `port.post`) reflects it — matching
 * `createFakeRedirectsPort`'s own "the fake's own store is the assertion surface" shape.
 */
export function createFakePostEditorPort(options: FakePostEditorPortOptions = {}): PostEditorPort & {
  /** The fake's current row — read directly to assert a save/delete's effect without a second `getPost` round-trip. */
  post: AdminPost;
  /** Every `putAutosave` draft this fake received, in call order. */
  readonly putAutosaveCalls: StandingDraftAutosaveInput[];
  /** Whether `discardAutosave` has been called at least once. */
  readonly discardAutosaveCalled: boolean;
  /** Every `updatePost` patch this fake received, in call order — the assertion surface for "did
   *  the editor actually SEND the basis version", which `post` alone cannot show (a patch the fake
   *  applied and a patch it merely received look identical in the stored row). */
  readonly updatePostCalls: Array<Parameters<PostEditorPort["updatePost"]>[0]["patch"]>;
  /** Advances the stored row as though a DIFFERENT operator had just saved it, without the editor
   *  under test knowing — the only way to reach a genuine stale-basis conflict rather than faking
   *  the rejection. */
  simulateConcurrentSave(required: Record<string, never>, optional?: { title?: string }): void;
} {
  return createFakePostEditorStore({ options });
}

function createFakePostEditorStore(
  { options }:
    { options: NonNullable<Parameters<typeof createFakePostEditorPort>[0]> }
): ReturnType<typeof createFakePostEditorPort> {
  const state = { post: options.post ?? { ...DEFAULT_POST } };
  const settings: PresentationSettings = {
    workspaceId: "fake-ws",
    activeThemeId: "fake-theme",
    updatedAt: new Date(0).toISOString(),
    ...options.presentation?.settings,
  };
  let autosave: StandingDraftAutosaveSnapshot | null = options.autosave ?? null;
  const putAutosaveCalls: StandingDraftAutosaveInput[] = [];
  let discardAutosaveCalled = false;
  const updatePostCalls: Array<Parameters<PostEditorPort["updatePost"]>[0]["patch"]> = [];

  return {
    get post() {
      return state.post;
    },
    set post(value) {
      state.post = value;
    },
    putAutosaveCalls,
    updatePostCalls,
    get discardAutosaveCalled() {
      return discardAutosaveCalled;
    },

    simulateConcurrentSave(_required, { title = "Saved by someone else" } = {}) {
      state.post = { ...state.post, title, version: state.post.version + 1 };
    },
    ...createFakePostResources({ state, options, settings }),
    ...createFakePostWrites({ updatePostCalls, options, state }),

    // Models the real guard, not just the happy path: `writeAutosave`
    // (`apps/website/src/features/post/repo.sqlite.ts`) is one `UPDATE ... WHERE version =
    // baseVersion`, so a draft built on a superseded basis is REFUSED — `{ applied: false }`, and
    // nothing is parked. Reproducing that here is what lets a test reach a genuine stale basis via
    // `simulateConcurrentSave` instead of stubbing the answer, which would pass whether or not the
    // editor reads `applied` at all. The call is still recorded: "the editor sent a write the
    // server threw away" is exactly the observation a stale-basis test needs.
    async putAutosave({ id, draft }, _options = {}) {
      if (id !== state.post.id) throw new Error(`fake post not found: ${id}`);
      putAutosaveCalls.push(draft);
      if (draft.baseVersion !== state.post.version) return { applied: false };
      autosave = { ...draft, savedAt: "2026-09-06T00:00:00.000Z", savedByPrincipalId: "user-local" };
      return { applied: true };
    },

    async getAutosave() {
      return { autosave };
    },

    async discardAutosave() {
      discardAutosaveCalled = true;
      autosave = null;
      return { ok: true };
    },
  };
}

function createFakePostWrites(
  { updatePostCalls, options, state }:
    Pick<Parameters<typeof createFakePostEditorStore>[0], "options"> &
    { updatePostCalls: Array<Parameters<PostEditorPort["updatePost"]>[0]["patch"]>; state: { post: AdminPost } }
): Pick<ReturnType<typeof createFakePostEditorPort>, "updatePost" | "deletePost" | "listPosts" | "uploadMedia" | "templatePreviewUrl"> {
  return {

    async updatePost({ target, patch }, _optional = {}) {
      updatePostCalls.push(patch);
      if (options.updatePostError) throw new Error(options.updatePostError);
      if (target.id !== state.post.id) throw new Error(`fake post not found: ${target.id}`);
      // The real route's optimistic-concurrency guard, modeled rather than stubbed (2026-09-06):
      // the same opt-in strict-equality compare `updatePost` runs server-side, rejecting with the
      // same `ApiError` shape `lib/api.ts` builds from a `409 VERSION_CONFLICT` body. Modeled here
      // so a hook test reaches a conflict by actually being stale (`simulateConcurrentSave`), not
      // by seeding a canned rejection that would pass just as happily if the editor never sent a
      // version at all.
      const { expectedVersion, hideCoverImageInBody, slugFromTitle, ...fields } = patch;
      assertExpectedVersion({ expectedVersion, post: state.post });
      // `fields`, not `patch` — `expectedVersion` is a basis to compare, never a column to store.
      state.post = { ...state.post, ...fields,
        ...(slugFromTitle ? { slug: postSlugForTitle({ title: fields.title ?? state.post.title }) } : {}),
        ...(hideCoverImageInBody !== undefined ? { ext: { ...state.post.ext, "post-presentation": { ...state.post.ext?.["post-presentation"], hideCoverImageInBody } } } : {}),
        version: state.post.version + 1 };
      return { post: state.post };
    },

    async deletePost({ id }, _optional = {}) {
      if (options.deletePostError) throw new Error(options.deletePostError);
      if (id !== state.post.id) throw new Error(`fake post not found: ${id}`);
      return { post: state.post };
    },

    async listPosts() {
      return { posts: (options.mentionablePosts ?? []).map((post) => ({ post })) };
    },

    async uploadMedia() {
      if (options.uploadMediaError) throw new Error(options.uploadMediaError);
      return { media: options.uploadMediaResult ?? DEFAULT_MEDIA };
    },

    // A distinct `fake://` scheme, not `api.templatePreviewUrl`'s real `siteUrl(...)`-wrapped
    // `/api/admin/...` shape — same "the fake proves the seam, not just the shape" reasoning
    // `createFakePageEditorPort`'s identical member documents.
    templatePreviewUrl({ id, templateChoice }, _optional = {}) {
      return `fake://template-preview/${id}?templateChoice=${templateChoice ?? ""}`;
    },
  };
}

function createFakePostResources(
  { state, options, settings }:
    Pick<Parameters<typeof createFakePostEditorStore>[0], "options"> &
    { state: { post: AdminPost }; settings: PresentationSettings }
): Pick<PostEditorPort, "createPost" | "getPost" | "getPresentation"> {
  return {

    async createPost(input, _options = {}) {
      state.post = { ...DEFAULT_POST, ...input, id: "created-post-1", slug: input.slug ?? postSlugForTitle({ title: input.title }), version: 1 };
      return { post: state.post };
    },

    async getPost() {
      // An ApiError like the real port's: a server refusal (404 "post not found") carries its reason.
      if (options.getPostError) throw new ApiError({ message: options.getPostError, status: 404 });
      return { post: state.post };
    },

    async getPresentation() {
      return {
        settings,
        availableThemes: options.presentation?.availableThemes ?? [],
        activeThemeTemplates: options.presentation?.activeThemeTemplates ?? [],
        activeThemeStaticPageIds: options.presentation?.activeThemeStaticPageIds ?? [],
      };
    },
  };
}

export interface PostEditorTiming {
  clock: Clock;
  schedule: (submit: () => void, delayMs: number) => () => void;
}

export const defaultPostEditorTiming: PostEditorTiming = {
  clock: { nowMs: () => Date.now() },
  schedule(submit, delayMs) {
    const timer = setTimeout(submit, delayMs);
    return () => clearTimeout(timer);
  },
};
