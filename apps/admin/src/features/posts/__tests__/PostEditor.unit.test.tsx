import { createPostEditorRouteKeyStore } from "@jini-ai/admin/posts/post-editor-route-key";
import { render, screen, waitFor, within, fireEvent, act } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { publishThemePreviewRefresh } from "../../themes/theme-preview-refresh";
import { PostEditor } from "../PostEditor";
import { createFakePostEditorPort } from "../hooks/post-editor-dependencies.hooks";
import { usePostEditor, useWiredPostEditor, type PostEditorController } from "../hooks/use-post-editor.hooks";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { postsApi } from "@/features/posts/posts-host-ports";
import { PAGE_PREVIEW_IFRAME_SANDBOX } from "@jini-ai/admin/pages/page-editor-rules";

// The shared Categories & Tags box reads its own taxonomy list and terms; stubbed to echo its
// content ref so this file's fetch queue and assertions stay about the editor itself (its own
// branches: `features/taxonomy/__tests__/TermPicker.unit.test.tsx`).
vi.mock("@jini-ai/admin/screens/taxonomy/TermPicker", () => ({
  TermPicker: (props: { contentType: string; contentId: string }) => (
    <div data-testid="term-picker">{`${props.contentType}/${props.contentId}`}</div>
  ),
}));
// The Content analysis card reads the plugin list itself; its own branches live in
// `features/content-analysis/__tests__/`. Stubbed for the same fetch-queue reason as TermPicker.
vi.mock("@jini-ai/admin/screens/content-analysis/ContentAnalysisCard", () => ({
  ContentAnalysisCard: (props: { post: { id: string; version: number }; title: string; bodyJson: unknown }) => (
    <div data-testid="content-analysis">{`${props.post.id}@${props.post.version}:${props.title}:${JSON.stringify(props.bodyJson)}`}</div>
  ),
}));

/**
 * jsdom omits `Range.getClientRects`/`Range.getBoundingClientRect` entirely (confirmed against the
 * installed jsdom: `Element.prototype.getClientRects` exists, `Range.prototype.getClientRects` does
 * not). Every describe block below that CLICKS a formatting-toolbar control drives a real TipTap
 * transaction, and TipTap's own `scrollIntoView` (`@tiptap/core`) calls `EditorView.coordsAtPos` →
 * `Range.getClientRects` on every dispatch, throwing `TypeError: target.getClientRects is not a
 * function` asynchronously (after the test's own assertions already ran, so it surfaces as an
 * unhandled rejection with a non-zero process exit, not a failing assertion). No prior suite in this
 * file ever clicked a toolbar control that moves the editor's own selection, which is why this gap
 * went unpolyfilled until now. Scoped to this file only (not the shared `src/__tests__/setup.ts`) —
 * purely additive (`typeof ... !== "function"` guards mean it never overrides a real implementation),
 * and no other suite in this package drives real TipTap transactions the way this file's real-editor
 * tests do.
 */
if (typeof Range.prototype.getClientRects !== "function") {
  // @ts-expect-error jsdom omission — see comment above
  Range.prototype.getClientRects = function () {
    return [];
  };
}
if (typeof Range.prototype.getBoundingClientRect !== "function") {
  // No `@ts-expect-error` here, unlike `getClientRects` above: this stub's return value is
  // structurally a `DOMRect` already, so the assignment typechecks on its own.
  Range.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
  };
}

/**
 * @file `PostEditor` — pins three new/fixed user-visible behaviors from the forms/PostEditor deep
 * pass: (1) the one-click Publish action (draft-only, saves and sets status in one request), (2)
 * the Delete confirmation moving from a blocking `window.confirm` to the shared `ConfirmDialog`
 * modal, and (3) the "← Posts" back link's kind-awareness fix (it used to point at `/admin/posts`
 * even while editing a page). Follows the RTL harness `FormEditor.unit.test.tsx` established for
 * this package.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const DRAFT_POST = {
  id: "p1",
  workspaceId: "w1",
  kind: "post" as const,
  title: "Hello world",
  slug: "hello-world",
  bodyJson: { type: "doc", content: [{ type: "paragraph" }] },
  status: "draft" as const,
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 1,
};

const DRAFT_PAGE = { ...DRAFT_POST, id: "pg1", kind: "page" as const, title: "About", slug: "about" };

/**
 * Real-editor click tests (formatting toolbar) need an actual text paragraph in the body — TipTap's
 * default cursor position on mount lands in the FIRST body block, not the `title` node (confirmed
 * empirically: `PostTitleDocument`'s `"title block+"` content spec keeps `title` out of the `block`
 * group entirely, so `Selection.atStart(doc)` skips past it) — so an empty first paragraph (the
 * shared `DRAFT_POST` above, which every other describe block in this file already asserts against
 * unchanged) works fine for inline marks but leaves nothing for `characterCount` beyond the title.
 * Kept as its OWN fixture rather than changing `DRAFT_POST` itself, since that would shift the
 * existing "CharacterCount readout" test's "11 characters" assertion (title-only) out from under it.
 */
const DRAFT_POST_WITH_BODY_TEXT = {
  ...DRAFT_POST,
  bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body text here" }] }] },
};

const OTHER_MENTIONABLE_POST = { id: "p2", workspaceId: "w1", kind: "post" as const, title: "Other Post", slug: "other-post" };

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;
/** Per-test override for the active theme's `templates` list; `[]` disables the picker. */
let activeThemeTemplates: string[];
/** Per-test override for the mention picker's own list — `[]` (the default) keeps every pre-existing
 *  assertion in this file unchanged (empty/disabled picker); the new "mention picker" describe block
 *  below overrides it to exercise the populated-list render and insert paths. */
let mentionablePostsFixture: Array<{ id: string; workspaceId: string; kind: "post" | "page"; title: string; slug: string }>;

/** Per-test override for the standing-draft autosave recovery check's GET response — `null` (the
 *  default) keeps every pre-existing assertion in this file unchanged (no banner); the "standing-
 *  draft autosave recovery banner" describe block below seeds one. */
let autosaveFixture: {
  bodyFormat: "doc" | "html";
  bodyJson?: Record<string, unknown>;
  bodyHtml?: string;
  title: string;
  slug: string;
  baseVersion: number;
  savedAt: string;
  savedByPrincipalId: string;
} | null;

/** How many DELETE `.../autosave` calls this test has seen — the discard/post-save-clear proof. */
let autosaveDiscardCalls = 0;

beforeEach(() => {
  fetchMock = vi.fn();
  activeThemeTemplates = [];
  mentionablePostsFixture = [];
  autosaveFixture = null;
  autosaveDiscardCalls = 0;
  // `useWiredPostEditor` (2026-08-11: `useAdminLocale`/`POSTS_DICT` moved out of `PostEditor.tsx`
  // and into the hook, per the standing i18n rule — see `use-post-editor.hooks.ts`'s file header)
  // now reads `core.language.locale` (via `useAdminLocale`) to build its own bound `t`, a real
  // `fetch` call this file's tests never queued for. Routed here, ahead of `fetchMock`, so it never
  // consumes a slot from the post-load/save `mockResolvedValueOnce` sequence every test below still
  // queues on `fetchMock` itself unchanged. An empty settings response resolves `loadLanguage()` to
  // `DEFAULT_LOCALE` ("en"), matching every assertion below, which was already written against the
  // untranslated English strings.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/settings/effective")) {
      return Promise.resolve(jsonResponse({ data: [] }));
    }
    // Post-template-picker feature — `PostEditor`'s load effect now fetches presentation settings
    // in a `Promise.all` alongside the post. Routed here for the same reason `/settings/effective`
    // is: queued via `mockResolvedValueOnce` it would eat the slot each test below reserved for its
    // own save/publish response, and the post-load would resolve `undefined`. Defaults to an empty
    // template list, which keeps the picker in its disabled "no templates for this theme" state —
    // what every pre-existing assertion in this file was written against.
    if (url.includes("/presentation")) {
      return Promise.resolve(
        jsonResponse({
          settings: { activeThemeId: "basic" },
          availableThemeIds: [],
          availableThemes: [],
          activeThemeTemplates,
          activeThemeStaticPageIds: [],
        })
      );
    }
    // Mention feature (2026-08-11) — `use-post-editor.hooks.ts`'s own load effect now also fires
    // `port.listPosts()` on mount, a real `fetch` call this file's tests never queued for either.
    // Same reasoning as `/settings/effective`/`/presentation` just above: routed here, ahead of
    // `fetchMock`, so it never eats a slot from the post-load/save `mockResolvedValueOnce` sequence
    // every test below still queues on `fetchMock` itself, unchanged. Matched on the BARE
    // `/workspaces/{ws}/posts` URL with no id segment AND no explicit method — `createPost` hits the
    // same bare URL but as a `POST`, and every per-post call (`getPost`/`updatePost`/`deletePost`)
    // always has an `/{id}` suffix, so this cannot accidentally intercept either. Defaults to no
    // other posts, which keeps the mention picker in its empty/disabled state — what every
    // pre-existing assertion in this file was written against.
    if (/\/posts$/.test(url) && (init?.method ?? "GET") === "GET") {
      return Promise.resolve(jsonResponse({ posts: mentionablePostsFixture.map((post) => ({ post })) }));
    }
    // Standing-draft autosave (2026-09-06) — `usePostEditor`'s own mount-time recovery check (a GET)
    // and its post-save clear (a DELETE, fired-and-forgotten — see `use-post-editor.hooks.ts`'s
    // `save()`) are both real `fetch` calls no test below ever queued for. Same reasoning as
    // `/settings/effective`/`/presentation`/the mention list just above: routed here so they never
    // eat a slot from the post-load/save `mockResolvedValueOnce` sequence every test still queues on
    // `fetchMock` itself. Defaults to "nothing to recover"/"cleared ok" — no test in this file
    // exercises the recovery banner itself; that behavior is covered at the hook level
    // (`use-post-editor.hooks.unit.test.tsx`'s own "standing-draft autosave + recovery" block).
    if (url.includes("/autosave")) {
      if ((init?.method ?? "GET") === "GET") return Promise.resolve(jsonResponse({ autosave: autosaveFixture }));
      if (init?.method === "DELETE") autosaveDiscardCalls += 1;
      return Promise.resolve(jsonResponse({ ok: true }));
    }
    return fetchMock(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Capture the real controller so formatting assertions inspect the document, not only toolbar state.
async function renderRealPostEditor() {
  let ctrl!: PostEditorController;
  function useHook({ postId }: { postId: string }) {
    ctrl = useWiredPostEditor({ postId: postId, routeKeys: createPostEditorRouteKeyStore() });
    return ctrl;
  }
  render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" usePostEditorHook={useHook} />);
  await screen.findByTitle("Bold (⌘B)");
  return ctrl;
}

function selectBodyText(ctrl: PostEditorController) {
  const editor = ctrl.editor!;
  let range!: { from: number; to: number };
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.textContent === "Body text here") {
      range = { from: pos + 1, to: pos + 1 + node.content.size };
    }
  });
  expect(range).toBeDefined();
  act(() => { editor.commands.setTextSelection(range); });
}

describe("Publish", () => {
  it("is offered for a draft post, saves and sets status to published in one request, then disappears", async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }))
      .mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_POST, status: "published", version: 2 } }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    const publishButton = await screen.findByRole("button", { name: /^publish$/i });
    await user.click(publishButton);

    expect(await screen.findByText(/published · version 2/i)).toBeInTheDocument();
    // One PUT for the publish, carrying status: "published" — not a second draft-preserving save.
    const publishCall = fetchMock.mock.calls[1];
    expect(publishCall[1]?.method).toBe("PUT");
    expect(JSON.parse(publishCall[1]?.body as string)).toMatchObject({ status: "published" });
    // Nothing left for Publish to do once the post is live.
    expect(screen.queryByRole("button", { name: /^publish$/i })).not.toBeInTheDocument();
  });

  it("is not offered for an already-published post", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_POST, status: "published" } }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    await screen.findByRole("button", { name: /^save$/i });
    expect(screen.queryByRole("button", { name: /^publish$/i })).not.toBeInTheDocument();
  });

  /**
   * M4 — neither button disabled while a save was in flight, unlike the Pages editor's twin. Drives
   * the DI seam directly (`renderPostEditor`/`postController`) rather than `fetch`, since this is
   * `PostEditorActions`' own wiring of `saving`, not `usePostEditor`'s internals (those are covered
   * in `use-post-editor.hooks.unit.test.tsx`).
   */
  it("disables Publish and Save while a save is in flight", () => {
    renderPostEditor({ status: "draft", saving: true });

    expect(screen.getByRole("button", { name: /^publish$/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^save$/i })).toBeDisabled();
  });
});

describe("Delete confirmation", () => {
  it("opens the ConfirmDialog instead of window.confirm, and only deletes on explicit confirm", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm");
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    const deleteButton = await screen.findByRole("button", { name: /^delete$/i });
    await user.click(deleteButton);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(await screen.findByText(/move to trash\?/i)).toBeInTheDocument();
    // Scoped to the dialog itself (post-title-in-document feature, 2026-08-11): the post's title
    // now ALSO renders inside the canvas as the doc's own title node
    // (`use-post-editor.hooks.ts`/`lib/post-title-extension.ts`), so a page-wide `getByText` for
    // "hello world" is ambiguous — there are legitimately two matches now, not a regression in the
    // dialog's own copy, which is what this assertion actually means to check.
    // Found from its own title, not the first `.confirm-dialog`: the editor also mounts the
    // "Nothing changed. Save anyway?" dialog (2026-10-10), so there are two in the DOM.
    const dialog = screen.getByText(/move to trash\?/i).closest(".confirm-dialog") as HTMLElement;
    expect(within(dialog).getByText(/hello world/i)).toBeInTheDocument();

    // Cancel leaves the post untouched — no DELETE fetched. `ConfirmDialog` stays mounted (its own
    // doc comment: the caller toggles `open`, never conditionally renders it), so "closed" here
    // means the `<dialog>` loses its `open` attribute, not that its text leaves the DOM.
    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    await waitFor(() => expect(dialog).not.toHaveAttribute("open"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("deletes and navigates away only after the dialog's own confirm action", async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }))
      .mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    await user.click(await screen.findByRole("button", { name: /^delete$/i }));
    await screen.findByText(/move to trash\?/i);
    await user.click(screen.getByRole("button", { name: /move to trash/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const deleteCall = fetchMock.mock.calls[1];
    expect(deleteCall[1]?.method).toBe("DELETE");
  });
});

describe("Title and slug fields — accessible names", () => {
  it("gives the title and slug fields a real accessible name, not just a placeholder", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    const titleInput = await screen.findByLabelText("Post title");
    expect(titleInput).toHaveAttribute("placeholder", "Post title");
    expect(screen.getByLabelText("URL slug")).toHaveValue("hello-world");
  });
});

describe("Formatting toolbar — alignment icons", () => {
  /**
   * Icons replacing the Left/Center/Right/Justify word labels (owner, 2026-08-11: "How come it
   * just doesn't use the icons? ... would be nice to have"). Mounts the REAL editor (not the
   * `editor: null` DI-seam used by the "Edit/Preview toolbar" describe block below) because
   * `Toolbar` only renders once TipTap has mounted — an icon-only button's accessible name comes
   * from `aria-label` alone (a screen reader ignores `title`), so this has to assert against a real
   * rendered button, not a stubbed controller that never renders `Toolbar` at all.
   */
  it("align buttons keep their accessible name via aria-label, with no visible text label left in the button", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    // Waits for the real TipTap editor to mount — `Toolbar` is null-gated on `editor` until then.
    await screen.findByTitle("Bold (⌘B)");

    for (const name of ["Align left", "Align center", "Align right", "Justify"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveAttribute("title", name);
      expect(button.textContent).toBe(""); // icon only — an <svg aria-hidden>, no word label
    }
  });
});

describe("CharacterCount readout", () => {
  /**
   * Owner's "anything and everything" extension list (2026-08-11) — a live character count in the
   * toolbar. Mounts the real editor (same reasoning as the alignment-icons describe block above):
   * `editor.storage.characterCount` only exists once TipTap has actually mounted with the
   * extension registered. `DRAFT_POST`'s title, "Hello world", is 11 characters — synthesized into
   * the doc's title node by `withTitleNode` on load, with the fixture's own empty paragraph
   * contributing nothing — so this also incidentally proves the count reflects the WHOLE doc
   * (title node included), not just the body paragraphs.
   */
  it("shows the live character count once the editor has mounted", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    expect(await screen.findByText("11 characters")).toBeInTheDocument();
  });

  it("uses the singular 'character' when the count is exactly 1", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ post: { ...DRAFT_POST, title: "H", bodyJson: { type: "doc", content: [{ type: "paragraph" }] } } }),
    );

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    expect(await screen.findByText("1 character")).toBeInTheDocument();
  });
});

describe("Post load — error and loading states", () => {
  it("shows the error notice, not the loading placeholder, when the load fails", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network down"));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    // A network failure reads as plain words; the shared failure notice carries the details.
    expect(await screen.findByText("This post didn't finish loading. Reload the page; nothing was changed.")).toBeInTheDocument();
    expect(screen.queryByText("network down")).not.toBeInTheDocument();
    expect(screen.queryByText(/loading editor/i)).not.toBeInTheDocument();
  });

  it("shows the loading placeholder before the post has loaded", () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    expect(screen.getByText(/loading editor/i)).toBeInTheDocument();
  });
});

/**
 * Formatting toolbar — click-driven command coverage. Mounts the REAL editor (same reasoning the
 * pre-existing "alignment icons"/"CharacterCount" blocks above already state) against
 * `DRAFT_POST_WITH_BODY_TEXT` so the default cursor position — the first BODY block, not the `title`
 * node, confirmed empirically — lands somewhere `toggleHeading`/`toggleBulletList`/etc. are
 * structurally valid (the `title` node is deliberately excluded from the `block` group, so a
 * block-level command issued from inside it silently no-ops).
 */
describe("Formatting toolbar — mark and block-type toggles", () => {
  it.each([
    ["Bold (⌘B)", "bold"],
    ["Italic (⌘I)", "italic"],
    ["Strikethrough", "strike"],
    ["Underline (⌘U)", "underline"],
    ["Highlight", "highlight"],
    ["Subscript", "subscript"],
    ["Superscript", "superscript"],
    ["Inline code", "code"],
    ["Heading 1", "h1"],
    ["Heading 2", "h2"],
    ["Heading 3", "h3"],
    ["Bullet list", "bullet"],
    ["Numbered list", "ordered"],
    ["Task list", "taskList"],
    ["Quote", "quote"],
    ["Code block", "codeBlock"],
  ])("clicking '%s' toggles its own aria-pressed state on", async (title) => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    const button = await screen.findByTitle(title);
    expect(button).toHaveAccessibleName(title.split(" (")[0]);
    expect(button).toHaveAttribute("aria-pressed", "false");
    await user.click(button);
    expect(button).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Selection bubble menu — mark toggles", () => {
  it.each([
    ["Bold", "bold"],
    ["Italic", "italic"],
    ["Underline", "underline"],
    ["Highlight", "highlight"],
  ])("clicking the bubble menu's '%s' applies that mark to the selected text", async (title, mark) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    selectBodyText(ctrl);
    // The bubble menu only shows for a focused editor with a non-empty selection.
    act(() => { ctrl.editor!.commands.focus(); });
    const button = await waitFor(() => {
      const found = screen.getAllByTitle(title).find((element) => element.closest(".bubble-formatting-menu"));
      expect(found).toBeDefined();
      return found!;
    });
    expect(button).toHaveAccessibleName(title);
    fireEvent.click(button);
    expect(ctrl.editor!.isActive(mark)).toBe(true);
  });
});

describe("Formatting toolbar — alignment button clicks", () => {
  it.each(["Align left", "Align center", "Align right", "Justify"])(
    "clicking '%s' sets its own aria-pressed state on",
    async (name) => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
      render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

      const button = await screen.findByRole("button", { name });
      expect(button).toHaveAttribute("aria-pressed", "false");
      await user.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
    },
  );
});

describe("Formatting toolbar — Link button", () => {
  // A modal <dialog> makes the page behind it inert, so in a browser the submit chain's `focus()`
  // cannot reach the editor while the URL dialog is open. jsdom has no inertness: it focuses the
  // editor, and React's post-commit focus restore then refocuses it without ProseMirror's selection,
  // which collapses to the doc start. Emulate inertness so the real close-then-refocus path runs.
  let nativeFocus: HTMLElement["focus"];
  beforeEach(() => {
    nativeFocus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function focus(this: HTMLElement, options?: FocusOptions) {
      const modal = document.querySelector("dialog[open]");
      if (modal && !modal.contains(this)) return;
      nativeFocus.call(this, options);
    };
  });
  afterEach(() => { HTMLElement.prototype.focus = nativeFocus; });

  it("validates the URL dialog, focuses its input and applies a link on Enter", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    selectBodyText(ctrl);
    // A model-only selection on a blurred editor is not a browser text selection.
    act(() => { ctrl.editor!.view.focus(); });
    expect(document.getSelection()?.toString()).toBe("Body text here");
    const link = await screen.findByTitle("Link");

    await user.click(link);
    const dialog = screen.getByRole("dialog", { name: "Link URL" });
    const url = within(dialog).getByRole("textbox", { name: "URL" });
    expect(url).toHaveFocus();
    expect(url).toHaveValue("https://");
    // The Chrome-check follow-up delays errors until the author edits or submits.
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    const beforeInvalidSubmit = ctrl.editor!.getJSON();
    await user.keyboard("{Enter}");
    expect(within(dialog).getByRole("button", { name: "Insert" })).toBeDisabled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Enter an HTTP or HTTPS URL.");
    expect(ctrl.editor!.getJSON()).toEqual(beforeInvalidSubmit);
    expect(dialog).toBeInTheDocument();
    await user.clear(url);
    await user.type(url, "https://example.com");
    expect(within(dialog).getByRole("button", { name: "Insert" })).toBeEnabled();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Link URL" })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Content" })).toHaveFocus());

    await waitFor(() => expect(link).toHaveAttribute("aria-pressed", "true"));
    expect(document.querySelector(".ProseMirror a")).toHaveAttribute("href", "https://example.com");
    expect(ctrl.editor!.getJSON().content![1].content![0].marks).toContainEqual({ type: "link", attrs: expect.objectContaining({ href: "https://example.com" }) });
  });

  it("removes the link on a second click while it is already active", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    selectBodyText(ctrl);
    act(() => { ctrl.editor!.view.focus(); });
    expect(document.getSelection()?.toString()).toBe("Body text here");
    const link = await screen.findByTitle("Link");

    await user.click(link);
    const dialog = screen.getByRole("dialog", { name: "Link URL" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "URL" }), { target: { value: "https://example.com" } });
    await user.click(within(dialog).getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Link URL" })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Content" })).toHaveFocus());
    await waitFor(() => expect(link).toHaveAttribute("aria-pressed", "true"));
    expect(document.querySelector(".ProseMirror a")).toHaveAttribute("href", "https://example.com");

    await user.click(link);
    expect(link).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector(".ProseMirror a")).not.toBeInTheDocument();
  });

  it("does nothing when the URL dialog is cancelled", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    const link = await screen.findByTitle("Link");

    await user.click(link);
    const dialog = screen.getByRole("dialog", { name: "Link URL" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Link URL" })).not.toBeInTheDocument();
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute("aria-pressed", "false");
  });
});

describe("Formatting toolbar — text/background color", () => {
  it("setting a text color shows the clear button; clearing it removes the color and the button", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    selectBodyText(ctrl);
    await screen.findByTitle("Bold (⌘B)");

    const colorInput = screen.getByLabelText("Text color");
    fireEvent.change(colorInput, { target: { value: "#ff0000" } });
    const clearButton = await screen.findByRole("button", { name: /clear text color/i });

    expect(ctrl.editor!.getAttributes("textStyle").color).toBe("#ff0000");
    expect(document.querySelector(".ProseMirror p span")).toHaveStyle("color: #ff0000");

    await user.click(clearButton);
    expect(screen.queryByRole("button", { name: /clear text color/i })).not.toBeInTheDocument();
    expect(ctrl.editor!.getAttributes("textStyle").color).toBeFalsy();
    expect(document.querySelector(".ProseMirror p [style*=\"color\"]")).not.toBeInTheDocument();
  });

  it("setting a background color shows the clear button; clearing it removes the color and the button", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    selectBodyText(ctrl);
    await screen.findByTitle("Bold (⌘B)");

    const colorInput = screen.getByLabelText("Background color");
    fireEvent.change(colorInput, { target: { value: "#00ff00" } });
    const clearButton = await screen.findByRole("button", { name: /clear background color/i });

    expect(ctrl.editor!.getAttributes("textStyle").backgroundColor).toBe("#00ff00");
    expect(document.querySelector(".ProseMirror p span")).toHaveStyle("background-color: #00ff00");

    await user.click(clearButton);
    expect(screen.queryByRole("button", { name: /clear background color/i })).not.toBeInTheDocument();
    expect(ctrl.editor!.getAttributes("textStyle").backgroundColor).toBeFalsy();
    expect(document.querySelector(".ProseMirror p [style*=\"background-color\"]")).not.toBeInTheDocument();
  });
});

describe("Formatting toolbar — font family/size/line height selects", () => {
  it.each([
    ["Font family", "ui-serif, Georgia, serif"],
    ["Font size", "14px"],
    ["Line height", "1.5"],
  ])("'%s' applies the chosen value, then reverts on 'Default'", async (label, someValue) => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    await screen.findByTitle("Bold (⌘B)");

    const select = screen.getByLabelText(label) as HTMLSelectElement;
    // Guard against a preset list change silently dropping this test's chosen option — an explicit
    // failure here is more useful than a false-pass "Default" no-op.
    const optionValues = Array.from(select.options).map((o) => o.value);
    expect(optionValues).toContain(someValue);

    await user.selectOptions(select, someValue);
    expect(select).toHaveValue(someValue);

    await user.selectOptions(select, "");
    expect(select).toHaveValue("");
  });
});

describe("Formatting toolbar — insert image by URL", () => {
  it("inserts a media-image node with the dialog src/alt", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    await screen.findByTitle("Bold (⌘B)");

    const trigger = screen.getByRole("button", { name: /img by url/i });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Image URL" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "URL" }), { target: { value: "https://example.com/pic.png" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Alt text (optional)" }), { target: { value: "A picture" } });
    await user.click(within(dialog).getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Image URL" })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Content" })).toHaveFocus());

    const img = await screen.findByRole("img", { name: "A picture" });
    expect(img).toHaveAttribute("src", "https://example.com/pic.png");
  });

  it("inserts nothing when the URL dialog is cancelled", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    await screen.findByTitle("Bold (⌘B)");

    const trigger = screen.getByRole("button", { name: /img by url/i });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Image URL" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(trigger).toHaveFocus();
    expect(document.querySelector(".media-image-node__preview")).not.toBeInTheDocument();
  });
});

describe("Formatting toolbar — insert YouTube video", () => {
  it("inserts a YouTube embed for a recognized URL", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    await screen.findByTitle("Bold (⌘B)");

    const trigger = screen.getByRole("button", { name: /youtube/i });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "YouTube video URL" });
    const url = within(dialog).getByRole("textbox", { name: "URL" });
    expect(within(dialog).queryByRole("textbox", { name: "Alt text (optional)" })).not.toBeInTheDocument();
    fireEvent.change(url, { target: { value: "https://example.com/video" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Enter a supported YouTube URL.");
    expect(within(dialog).getByRole("button", { name: "Insert" })).toBeDisabled();
    fireEvent.change(url, { target: { value: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } });
    await user.click(within(dialog).getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "YouTube video URL" })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Content" })).toHaveFocus());

    expect(document.querySelector("[data-youtube-video] iframe")).toBeInTheDocument();
    expect(document.querySelector("[data-youtube-video] iframe")).toHaveAttribute("src", expect.stringContaining("/embed/dQw4w9WgXcQ"));
    expect(ctrl.editor!.getJSON().content).toContainEqual(expect.objectContaining({ type: "youtube", attrs: expect.objectContaining({ src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }) }));
  });

  it("inserts nothing when the URL dialog is cancelled", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    await screen.findByTitle("Bold (⌘B)");

    const trigger = screen.getByRole("button", { name: /youtube/i });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "YouTube video URL" });
    // Browsers deliver Escape as the native dialog cancel event; jsdom has no modal key handling.
    fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
    expect(screen.queryByRole("dialog", { name: "YouTube video URL" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    expect(document.querySelector("[data-youtube-video] iframe")).not.toBeInTheDocument();
  });
});

describe("Formatting toolbar — mention picker", () => {
  it("inserts a mention node for the chosen post, excluding the post being edited from the options", async () => {
    mentionablePostsFixture = [OTHER_MENTIONABLE_POST, { ...DRAFT_POST, workspaceId: "w1" }];
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    await screen.findByTitle("Bold (⌘B)");

    const select = screen.getByLabelText("Mention a post") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["", "other-post"]); // current post excluded

    fireEvent.change(select, { target: { value: "other-post" } });
    expect(document.querySelector('[data-type="mention"]')).toBeInTheDocument();
    const mention = document.querySelector('[data-type="mention"]');
    expect(mention).toHaveAttribute("data-id", "other-post");
    expect(mention).toHaveAttribute("data-label", "Other Post");
    expect(mention).toHaveTextContent("Other Post");
    expect(ctrl.editor!.getJSON().content![1].content).toContainEqual(expect.objectContaining({ type: "mention", attrs: expect.objectContaining({ id: "other-post", label: "Other Post" }) }));
  });

  it("does nothing when the selected slug matches no mentionable post", async () => {
    mentionablePostsFixture = [OTHER_MENTIONABLE_POST];
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    await screen.findByTitle("Bold (⌘B)");

    const select = screen.getByLabelText("Mention a post") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "no-such-slug" } });

    expect(document.querySelector('[data-type="mention"]')).not.toBeInTheDocument();
  });
});

describe("Formatting toolbar — code block language picker", () => {
  it("choosing a language converts the current block to a code block set to that language", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    const codeBlockBtn = await screen.findByTitle("Code block");
    expect(codeBlockBtn).toHaveAttribute("aria-pressed", "false");

    const languageSelect = screen.getByLabelText("Code language") as HTMLSelectElement;
    await user.selectOptions(languageSelect, "python");

    expect(codeBlockBtn).toHaveAttribute("aria-pressed", "true");
    expect(languageSelect).toHaveValue("python");
  });
});

describe("Formatting toolbar — divider and table inserts", () => {
  it("Divider inserts a horizontal rule", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    await screen.findByTitle("Bold (⌘B)");

    await user.click(screen.getByTitle("Divider"));
    expect(document.querySelector(".ProseMirror hr")).toBeInTheDocument();
  });

  it("Table inserts a 3x3 table with a header row", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
    await screen.findByTitle("Bold (⌘B)");

    await user.click(screen.getByTitle("Insert table"));
    expect(document.querySelector(".ProseMirror table")).toBeInTheDocument();
    const rows = document.querySelectorAll(".ProseMirror table tr");
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.children).toHaveLength(3);
    expect(rows[0].querySelectorAll("th")).toHaveLength(3);
    for (const row of Array.from(rows).slice(1)) expect(row.querySelectorAll("td")).toHaveLength(3);
  });
});

describe("Formatting toolbar — Undo/Redo", () => {
  // Select actual body text so Undo/Redo exercise a document transaction.
  it("Undo reverts the toggled mark and enables Redo; Redo restores the document mark", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    const ctrl = await renderRealPostEditor();
    selectBodyText(ctrl);

    const bold = await screen.findByTitle("Bold (⌘B)");
    const redoBtn = screen.getByTitle("Redo (⌘⇧Z)");
    expect(redoBtn).toBeDisabled(); // nothing to redo yet

    await user.click(bold);
    expect(bold).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByTitle("Undo (⌘Z)"));
    expect(bold).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector(".ProseMirror p strong")).not.toBeInTheDocument();
    expect(redoBtn).not.toBeDisabled(); // the undo just made a redo available

    await user.click(redoBtn);
    expect(bold).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector(".ProseMirror p strong")).toHaveTextContent("Body text here");
    expect(redoBtn).toBeDisabled();
  });
});

describe("Back-to-list link", () => {
  it("points at the Posts list for a post", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    const link = await screen.findByRole("link", { name: /posts/i });
    expect(link).toHaveAttribute("href", "/admin/posts");
  });

  it("points at the Pages list for a page — was hardcoded to Posts regardless of kind", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_PAGE }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="pg1" />);

    const link = await screen.findByRole("link", { name: /pages/i });
    expect(link).toHaveAttribute("href", "/admin/pages");
  });
});

/** The template picker shares the `combobox` role with the status select, so match its agent handle. */
function templateSelect(): HTMLSelectElement {
  const el = document.querySelector('[data-agent-element="post-template-choice"]');
  if (!(el instanceof HTMLSelectElement)) throw new Error("template picker not rendered");
  return el;
}

describe("Template picker", () => {
  /**
   * The picker's two non-obvious behaviors, both load-bearing for the site render:
   * a post with no saved choice must show the theme's FIRST template selected (never "No template
   * chosen"), and picking "No template chosen" must persist as `""` — not `null`. `""` is what the
   * render path reads as a deliberate opt-out; `null` means "never chosen" and falls back. A `||`
   * on the change handler collapses the two, which is how 11 published posts ended up serving a
   * diagnostic page.
   */
  it("defaults an unset post to the theme's first template rather than 'No template chosen'", async () => {
    activeThemeTemplates = ["blog-post.html", "long-form.html"];
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_POST, templateChoice: null } }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    await screen.findByRole("button", { name: /^save$/i });
    const select = templateSelect();
    await waitFor(() => expect(select).toHaveValue("blog-post.html"));
  });

  // Characterization test (2026-08-20, `PostEditorToolbarEnd` extraction pass) — pins a branch that
  // had no prior coverage in this file: an `"html"`-format record (a Page routed through this same
  // `/admin/posts/{id}` screen — see `PostEditor.tsx`'s own file header) has nothing to pick a Post
  // template for, so the whole picker must not render at all, not just show empty/disabled.
  it("renders no template picker at all for an html-format record (a Page)", async () => {
    activeThemeTemplates = ["blog-post.html"];
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_PAGE, bodyFormat: "html" } }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="pg1" />);

    await screen.findByRole("button", { name: /^save$/i });
    expect(document.querySelector(".jini-editor-template-picker")).not.toBeInTheDocument();
  });

  it("the View Template button is disabled once 'No template chosen' is selected", async () => {
    const user = userEvent.setup();
    activeThemeTemplates = ["blog-post.html"];
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_POST, templateChoice: "blog-post.html" } }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    await screen.findByRole("button", { name: /^save$/i });
    expect(screen.getByRole("button", { name: /view template/i })).toBeEnabled();
    await user.selectOptions(templateSelect(), "");
    expect(screen.getByRole("button", { name: /view template/i })).toBeDisabled();
  });

  it("clicking View Template opens the read-only modal for the selected template", async () => {
    const user = userEvent.setup();
    activeThemeTemplates = ["blog-post.html"];
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_POST, templateChoice: "blog-post.html" } }));
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        // 2026-08-19 architecture audit finding 1: every real static theme (`basic` included) is
        // `apiVersion: 2`, whose page templates live under `render/pages/`, not `pages/` — pinned
        // exactly here (not just `includes("/theme-assets/")`) so this end-to-end test would have
        // caught the original bug (a v1-only fetch URL that 404s for every v2 theme).
        if (url === "/theme-assets/basic/render/pages/blog-post.html") {
          return Promise.resolve(new Response("<p>hi</p>", { status: 200 }));
        }
        if (url.includes("/theme-assets/")) return Promise.resolve(new Response("not found", { status: 404 }));
        if (url.includes("/settings/effective")) return Promise.resolve(jsonResponse({ data: [] }));
        if (url.includes("/presentation")) {
          return Promise.resolve(
            jsonResponse({
              settings: { activeThemeId: "basic" },
              availableThemeIds: [],
              availableThemes: [{ id: "basic", tier: "static", apiVersion: 2 }],
              activeThemeTemplates,
              activeThemeStaticPageIds: [],
            }),
          );
        }
        return fetchMock(input);
      }),
    );

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    await screen.findByRole("button", { name: /^save$/i });
    await user.click(screen.getByRole("button", { name: /view template/i }));

    // "blog-post.html" also appears as the picker's own <option> text, so scope to the modal's
    // title node specifically rather than a bare `findByText` (which errors on the ambiguity).
    await waitFor(() => expect(document.querySelector("[data-preview-modal-title]")).toHaveTextContent("blog-post.html"));
    expect(await screen.findByText("<p>hi</p>")).toBeInTheDocument();
  });

  it('persists an explicit "No template chosen" as "" so the opt-out is distinguishable from never-chosen', async () => {
    const user = userEvent.setup();
    activeThemeTemplates = ["blog-post.html"];
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_POST, templateChoice: "blog-post.html" } }))
      .mockResolvedValueOnce(jsonResponse({ post: { ...DRAFT_POST, templateChoice: "", version: 2 } }));

    render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);

    await screen.findByRole("button", { name: /^save$/i });
    await user.selectOptions(templateSelect(), "");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    const body = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    // A later call is the version recheck after the Save settles (tv-bugs3b B2): a read, never a second write.
    for (const [, init] of fetchMock.mock.calls.slice(2)) expect((init as RequestInit | undefined)?.method ?? "GET").toBe("GET");
    expect(body.templateChoice).toBe("");
    expect(body.templateChoice).not.toBeNull();
  });
});

/**
 * Edit/Preview toolbar (2026-08-11) — drives `PostEditor` through the `usePostEditorHook` DI seam
 * rather than `fetch` mocks, same convention `PageEditor.unit.test.tsx` established for its own
 * "view toggle" suite: this is about `PostEditor`'s own tab-switching wiring and preview-eligibility
 * branching, not `usePostEditor`'s internals, and the seam already exists for exactly this. `editor:
 * null` throughout — none of these tests need a mounted TipTap instance (`EditorContent`/`Toolbar`
 * both already null-gate on it), and stubbing it keeps the suite fast, matching `PostEditorProps`'s
 * own doc comment on why the seam exists.
 */
function postController(overrides: Partial<PostEditorController> = {}): PostEditorController {
  const post = overrides.post ?? (DRAFT_POST as AdminPost);
  const templateChoice = overrides.templateChoice ?? null;
  // Named UI actions use the same save collaborator as the real controller.
  const save = overrides.save ?? vi.fn();
  const setConfirmingDelete = vi.fn();
  const setShowTemplateModal = vi.fn();
  return {
    onPublish: () => save({}, { statusOverride: "published" }),
    onSave: () => save({}),
    onDeleteClick: () => setConfirmingDelete(true),
    onDeleteCancel: () => setConfirmingDelete(false),
    confirmingUnchangedSave: false,
    onUnchangedSaveConfirm: vi.fn(),
    onUnchangedSaveCancel: vi.fn(),
    onViewTemplateClick: () => setShowTemplateModal(true),
    onCloseTemplateModal: () => setShowTemplateModal(false),
    post,
    editor: null,
    title: "Hello world",
    setTitle: vi.fn(),
    slug: "hello-world",
    setSlug: vi.fn(),
    status: "draft",
    setStatus: vi.fn(),
    templateChoice,
    setTemplateChoice: vi.fn(),
    availableTemplates: [],
    mentionablePosts: [],
    activeThemeId: null,
    activeThemeTier: null,
    activeThemeApiVersion: undefined,
    overridesThemePage: false,
    setOverridesThemePage: vi.fn(),
    publishAtInput: "",
    setPublishAtInput: vi.fn(),
    scheduled: false,
    featuredMediaId: null,
    setFeaturedMediaId: vi.fn(),
    author: "",
    setAuthor: vi.fn(),
    showAuthor: false,
    setShowAuthor: vi.fn(),
    hideCoverImageInBody: true,
    setHideCoverImageInBody: vi.fn(),
    hasSlugCollision: false,
    view: "edit",
    setView: vi.fn(),
    // Preview fullscreen, Level 1 (2026-09-15) — `false`/no-op by default so every pre-existing test
    // in this file (written before this field existed) keeps seeing the collapsed, byte-for-byte
    // unchanged pane. The "Preview fullscreen" describe block below overrides both.
    previewExpanded: false,
    togglePreviewExpanded: vi.fn(),
    message: null,
    error: null,
    // M4 (2026-09-20) — `false` by default so every pre-existing test in this file (written before
    // this field existed) keeps seeing enabled Save/Publish buttons; the dedicated test below
    // overrides it.
    saving: false,
    confirmingDelete: false,
    deleting: false,
    confirmLeave: () => true,
    dirty: false,
    contentDirty: false,
    // Defaults to the SAME shape `defaultPostEditorPort.templatePreviewUrl` produces (the real
    // `api.templatePreviewUrl`), so the pre-existing "Edit/Preview toolbar" characterization tests
    // below — written when `PostPreview` called `api.templatePreviewUrl` itself — still see realistic
    // URLs without restating that logic. Mirrors `PageEditor.unit.test.tsx`'s identical fixture.
    templatePreviewUrl: post ? postsApi.templatePreviewUrl({ id: post.id, templateChoice }) : "",
    // `null` by default, matching `editor: null` above — see this describe block's own comment on
    // why a `null` `bodyJson` means the debounced auto-submit effect never fires in this DI harness.
    bodyJson: null,
    showTemplateModal: false,
    previewFormRef: vi.fn(),
    previewFormTarget: post ? `post-preview-pending-${post.id}` : "",
    save,
    // Standing-draft autosave (2026-09-06). Present because `PostEditorController` requires them,
    // not because this DI harness exercises the recovery banner — `recoverableDraft: null` is the
    // "nothing parked", banner-not-rendered case every test in this file wants.
    recoverableDraft: null,
    restoreRecoveredDraft: vi.fn(),
    discardRecoveredDraft: vi.fn(),
    // Stale basis (2026-09-06). `null` is "autosave is healthy", so the notice never renders in the
    // pre-existing tests here — its own suite below overrides it.
    autosaveStaleBasis: null,
    pendingExternalVersion: null,
    loadExternalChange: vi.fn(),
    dismissExternalChange: vi.fn(),
    // Optimistic concurrency (2026-09-06) — same reasoning as the autosave three just above:
    // `saveConflict: null` is "no conflict", so `PostVersionConflictBanner` never renders here.
    saveConflict: null,
    saveOverwritingConflict: vi.fn(),
    dismissSaveConflict: vi.fn(),
    remove: vi.fn(),
    t: (key: string) => key,
    ...overrides,
  };
}

function renderPostEditor(overrides: Partial<PostEditorController> = {}) {
  const ctrl = postController(overrides);
  const usePostEditorHook = () => ctrl;
  const utils = render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" usePostEditorHook={usePostEditorHook} />);
  return { ctrl, ...utils };
}

describe("Recovery and version-conflict banners", () => {
  it("renders the save conflict and wires overwrite and keep-editing independently", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ saveConflict: { expectedVersion: 1, currentVersion: 2, attemptedStatus: undefined } });
    expect(screen.getByText(/someone else saved/i)).toHaveTextContent(/version 2/i);
    await user.click(screen.getByRole("button", { name: "Replace their version" }));
    expect(ctrl.saveOverwritingConflict).toHaveBeenCalledTimes(1);
    expect(ctrl.dismissSaveConflict).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(ctrl.dismissSaveConflict).toHaveBeenCalledTimes(1);
    expect(ctrl.saveOverwritingConflict).toHaveBeenCalledTimes(1);
  });

  it("offers the parked draft and wires Restore and Discard independently", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ recoverableDraft: {
      bodyFormat: "doc", bodyJson: DRAFT_POST.bodyJson, title: "Parked work", slug: "hello-world",
      baseVersion: 1, savedAt: new Date().toISOString(), savedByPrincipalId: "operator-1",
    } });
    expect(screen.getByText(/unsaved changes from/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(ctrl.restoreRecoveredDraft).toHaveBeenCalledTimes(1);
    expect(ctrl.discardRecoveredDraft).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(ctrl.discardRecoveredDraft).toHaveBeenCalledTimes(1);
    expect(ctrl.restoreRecoveredDraft).toHaveBeenCalledTimes(1);
  });
});

describe("Edit/Preview toolbar", () => {
  it("marks the active view tab as selected", () => {
    renderPostEditor({ view: "edit" });
    expect(screen.getByRole("tab", { name: "Editor" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "false");
  });

  it("clicking the Preview tab calls setView('preview')", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ view: "edit" });
    await user.click(screen.getByRole("tab", { name: "Preview" }));
    expect(ctrl.setView).toHaveBeenCalledWith("preview");
  });

  it("switches the real controller from the editor body to a preview iframe", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
    await renderRealPostEditor();
    expect(document.querySelector(".ProseMirror")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Preview" }));
    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector("iframe")).toBeInTheDocument();
    expect(document.querySelector(".ProseMirror")).not.toBeInTheDocument();
  });

  it("clicking the Edit tab calls setView('edit')", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ view: "preview" });
    await user.click(screen.getByRole("tab", { name: "Editor" }));
    expect(ctrl.setView).toHaveBeenCalledWith("edit");
  });

  /** This `.segmented` row is hand-rolled `role="tablist"`/`role="tab"` markup, not a `<TabBar>`,
   *  same shape as `PageEditor.tsx`'s own view row (3da7686cc) — no `onKeyDown` on the tablist and
   *  both buttons sat in the native Tab order. */
  it("ArrowRight moves to the next view tab and takes focus with it", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ view: "edit" });

    screen.getByRole("tab", { name: "Editor" }).focus();
    await user.keyboard("{ArrowRight}");

    expect(ctrl.setView).toHaveBeenCalledWith("preview");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Preview" }));
  });

  it("End moves to the last view tab and Home back to the first", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ view: "edit" });

    screen.getByRole("tab", { name: "Editor" }).focus();
    await user.keyboard("{End}");
    expect(ctrl.setView).toHaveBeenLastCalledWith("preview");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Preview" }));

    await user.keyboard("{Home}");
    expect(ctrl.setView).toHaveBeenLastCalledWith("edit");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Editor" }));
  });

  it("keeps one roving tab stop: only the active view tab is in the native Tab order", () => {
    renderPostEditor({ view: "preview" });

    expect(screen.getByRole("tab", { name: "Preview" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "Editor" })).toHaveAttribute("tabindex", "-1");
  });

  it("renders the Tiptap body editor, not the preview iframe, in edit view", () => {
    renderPostEditor({ view: "edit" });
    expect(document.querySelector('[data-agent-element="post-body"]')).toBeInTheDocument();
    expect(screen.queryByTitle("Post preview")).not.toBeInTheDocument();
  });

  // 2026-10-04 (owner): every post-preview branch carries the page editor's OWN sandbox constant —
  // one source, so the two editors' flags can never drift apart (`PAGE_PREVIEW_IFRAME_SANDBOX`'s doc
  // says why each flag is there; `rules.unit.test.ts` pins the flag set itself).
  it.each([
    ["live site", { status: "published", dirty: false, contentDirty: false, slug: "hello-world" }],
    ["template", { status: "published", dirty: true, contentDirty: false, templateChoice: "blog-post.html" }],
    ["pending-content POST", { status: "published", dirty: true, contentDirty: true }],
  ] as const)("sandboxes the %s preview iframe with the page editor's shared flag set", (_branch, state) => {
    renderPostEditor({ view: "preview", ...state });
    expect(screen.getByTitle("Post preview")).toHaveAttribute("sandbox", PAGE_PREVIEW_IFRAME_SANDBOX);
  });

  it("renders the preview iframe, not the Tiptap body editor, in preview view", () => {
    renderPostEditor({ view: "preview" });
    expect(screen.getByTitle("Post preview")).toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="post-body"]')).not.toBeInTheDocument();
  });

  // Clean content also uses the authenticated route: a public URL would reintroduce consent UI.
  it("clean published preview uses the authenticated render path, where consent is excluded", () => {
    renderPostEditor({ view: "preview", status: "published", dirty: false, contentDirty: false, slug: "hello-world" });
    const preview = screen.getByTitle("Post preview");
    expect(preview).toHaveAttribute("src", expect.stringContaining("/p1/template-preview"));
    expect(screen.queryByText(/preview them with the theme/i)).not.toBeInTheDocument();
  });

  it("keeps pending post content on the authenticated route after tool navigation", () => {
    const { container } = renderPostEditor({ view: "preview", dirty: true, contentDirty: true });
    act(() => publishThemePreviewRefresh({ revision: "post-consent-refresh", path: "/public-page" }));
    expect(screen.getByTitle("Post preview")).not.toHaveAttribute("src");
    expect(container.querySelector("form")).toHaveAttribute("action", expect.stringContaining("/p1/template-preview"));
    expect(container.querySelector('input[name="bodyJson"]')).not.toBeNull();
  });

  it("shows one translated muted consent note only in preview", () => {
    const note = "Cookie banner hidden in preview. Embedded videos may not play here; open the page to check.";
    const { unmount } = renderPostEditor({ view: "preview", t: (key: string) => `T:${key}` });
    expect(screen.getAllByText(`T:${note}`)).toHaveLength(1);
    expect(screen.getByText(`T:${note}`)).toHaveClass("field-hint", "editor-preview-note");
    expect(screen.getByText(`T:${note}`).closest(".post-editor-pane")).not.toBeNull();
    unmount();
    renderPostEditor({ view: "edit", t: (key: string) => `T:${key}` });
    expect(screen.queryByText(`T:${note}`)).toBeNull();
  });

  // Owner-reported bug (2026-09-11): "the preview should always show the css and template and all
  // that properly." `canShowTemplatePreview` still requires `status === "published"` (a draft's own
  // `{"type":"content"}` slot does not survive the shared render pipeline's visibility-filtered
  // "content" resolver on a plain `GET` — confirmed live in `admin-post-template-preview.test.ts`'s
  // own draft case), so a clean draft still can't take branch 2. But it MUST take branch 3 now
  // (POSTed `bodyJson` bypasses that same visibility guard for this one id) rather than fall through
  // to the raw editor-buffer sandbox that branch used to be gated behind `contentDirty` for — this is
  // the exact regression this test used to lock in as "intended" before the fix (see
  // `post-editor-preview-branches.spec.ts`'s own e2e equivalent for the real-browser proof, including
  // that the real media in the body renders too, not just the chrome).
  it("preview shows the themed live-template render, via the POSTed pending-content branch, for a CLEAN draft post — not the raw editor-buffer fallback", () => {
    renderPostEditor({ view: "preview", status: "draft", dirty: false, contentDirty: false });
    const preview = screen.getByTitle("Post preview");
    expect(preview, "a clean draft must not resolve to a real src (branches 1/2 both require different things this scenario lacks)").not.toHaveAttribute("src");
    expect(preview, "and must not fall back to SrcDocSandbox's srcdoc-based raw render either").not.toHaveAttribute("srcdoc");

    const form = document.querySelector("form[method='post']");
    expect(form, "a clean draft must reach the same hidden-form POST branch a dirty draft/post does").not.toBeNull();
    expect(form).toHaveAttribute("action", expect.stringContaining("/p1/template-preview"));
    expect(screen.queryByText(/publish this post to preview it with the theme/i), "the old rough-render notice must never show again").not.toBeInTheDocument();
    // The unsaved-edits notice was removed (owner, 2026-10-10); the frame stands alone.
    expect(screen.queryByText(/previewing your unsaved edits through the live template/i)).toBeNull();
  });

  // A published post scheduled for later has no public URL until its go-live time (it 404s), so
  // its preview must take the draft's pending-content branch, not iframe the live URL.
  it("preview of a SCHEDULED published post renders like a draft, not the live URL that 404s until go-live", () => {
    renderPostEditor({ view: "preview", status: "published", scheduled: true, dirty: false, contentDirty: false, slug: "hello-world" });
    const preview = screen.getByTitle("Post preview");
    expect(preview).not.toHaveAttribute("src");
    expect(document.querySelector("form[method='post']")).toHaveAttribute("action", expect.stringContaining("/p1/template-preview"));
    // The unsaved-edits notice was removed (owner, 2026-10-10); the frame stands alone.
    expect(screen.queryByText(/previewing your unsaved edits through the live template/i)).toBeNull();
  });

  // Template-preview fix (2026-08-11) — the reported bug's exact repro: picking a DIFFERENT template
  // on an otherwise-untouched published post. `dirty` is correctly `true` (an unsaved `templateChoice`
  // change), but `contentDirty` stays `false` — this must show a real templated render, not the
  // editor-buffer sandbox. Before the fix, `dirty` alone gated the fallback, so switching templates
  // rendered unstyled and looked identical across every template (the fallback never read
  // `templateChoice`).
  it("preview shows a real templated render, with the pending template in the URL, when only the template choice is dirty on a published post", () => {
    renderPostEditor({
      view: "preview",
      status: "published",
      dirty: true,
      contentDirty: false,
      templateChoice: "blog-post.html",
    });
    const preview = screen.getByTitle("Post preview");
    expect(preview).toHaveAttribute("src", expect.stringContaining("/p1/template-preview"));
    expect(preview).toHaveAttribute("src", expect.stringContaining("templateChoice=blog-post.html"));
    // Preview notice lines were removed (owner, 2026-10-10).
    expect(screen.queryByText(/save to update the live post/i)).toBeNull();
  });

  // Pending-content preview fix (2026-08-12, the owner's own reported bug) — a published post with
  // unsaved BODY edits (`contentDirty: true`) used to fall all the way to the raw `SrcDocSandbox`
  // fallback (no `src`, a `srcDoc` string instead). It now gets its OWN themed branch: neither `src`
  // nor `srcDoc` is set directly (see `PostPreview`'s own doc, branch 3) — instead a hidden
  // `<form method="post" target="{iframe name}">` is rendered alongside the iframe, ready to carry
  // `bodyJson` into it. `editor: null` in this DI harness means the debounced auto-submit effect
  // never fires (it bails out on a `null` `bodyJson` — see `PostPreview`'s effect), so this only
  // asserts the static markup shape, not a real navigation; `post-editor-preview-branches.spec.ts`
  // covers the real submit+navigate behavior end to end in a browser.
  it("preview shows a themed live-template render, carried via a hidden form POST, when the post body itself has unsaved edits", () => {
    renderPostEditor({ view: "preview", status: "published", dirty: true, contentDirty: true });
    const preview = screen.getByTitle("Post preview");
    expect(preview).not.toHaveAttribute("src");
    expect(preview).not.toHaveAttribute("srcdoc");
    const previewName = preview.getAttribute("name");
    expect(previewName).toBeTruthy();

    // The hidden form's `target` must match the iframe's `name` exactly — that's what routes a form
    // submit into it instead of the top-level document.
    const form = document.querySelector("form[method='post']");
    expect(form).not.toBeNull();
    expect(form).toHaveAttribute("target", previewName as string);
    expect(form).toHaveAttribute("action", expect.stringContaining("/p1/template-preview"));

    // The unsaved-edits notice was removed (owner, 2026-10-10); the frame stands alone.
    expect(screen.queryByText(/previewing your unsaved edits through the live template/i)).toBeNull();
  });

  // 2026-09-09 widening — a DIRTY draft now gets the same themed POST-form preview a dirty published
  // post does (branch 3), not the rough editor-buffer fallback (branch 4): `template-preview.ts`'s
  // `pendingBodyJson` override already bypassed the visibility guard for a draft's own id, so
  // `status === "published"` was never load-bearing for this branch's correctness.
  it("preview shows the same themed live-template render for a draft post with unsaved edits, not the raw editor buffer", () => {
    renderPostEditor({ view: "preview", status: "draft", dirty: true, contentDirty: true });
    const preview = screen.getByTitle("Post preview");
    expect(preview).not.toHaveAttribute("src");
    expect(preview).not.toHaveAttribute("srcdoc");
    const form = document.querySelector("form[method='post']");
    expect(form).not.toBeNull();
    expect(form).toHaveAttribute("action", expect.stringContaining("/p1/template-preview"));
    // The unsaved-edits notice was removed (owner, 2026-10-10); the frame stands alone.
    expect(screen.queryByText(/previewing your unsaved edits through the live template/i)).toBeNull();
  });

  // Visibility-gap fix — mirrors `PageEditor.tsx`'s own equivalent test in
  // `pages/__tests__/PageEditor.unit.test.tsx` ("places the raw-body-fallback notice BEFORE the preview
  // frame"), which fixed this exact gap for Pages on 2026-08-11 but was never ported to Posts. A
  // brand-new post is always a draft, so this is the very first thing an operator sees in Preview —
  // now the pending-content notice, not the retired raw-fallback one (2026-09-11) — and it must render
  // BEFORE `.post-editor-pane`, not after: `main.jini-admin-content`'s internal scroll container hid a
  // notice placed after the (previously full-pane-height) fallback (confirmed live, QA dispatch
  // 2026-09-06). Asserts DOM order, not mere presence — presence alone already passed before that fix;
  // the bug was the notice being unreachable, not missing.
  //
  // 2026-10-10: the owner had that pending-content notice removed outright ("remove that and move the
  // preview up"), so nothing sits above the frame for a draft any more.
  it("shows no pending-content notice above the preview frame for a draft", () => {
    renderPostEditor({ view: "preview", status: "draft", dirty: false, contentDirty: false });
    expect(screen.queryByText(/previewing your unsaved edits through the live template/i)).toBeNull();
    expect(screen.getByTitle("Post preview")).toBeInTheDocument();
  });

  // The template picker is a publish-time setting, not tab-specific content — it has to survive the
  // toolbar restructure (2026-08-11: moved out of its own `.editor-slug-row` into this toolbar's
  // right-hand side) and stay visible regardless of which tab is active.
  it("keeps the template picker visible in preview view, not just edit view", () => {
    renderPostEditor({ view: "preview", availableTemplates: ["blog-post.html"], templateChoice: "blog-post.html" });
    expect(document.querySelector('[data-agent-element="post-template-choice"]')).toBeInTheDocument();
  });

  // Agent reach (2026-09-15) — `page.find_elements`/`page.click` match on `data-agent-element`
  // only, never CSS selectors or visible text (`@jini-ai/agentic`'s own element-handles module), so
  // these tabs were unreachable by the assistant before this tag existed even though a human could
  // already click them — see `post-editor-agent-drive.unit.test.tsx` for the real-driver proof this
  // characterizes only the markup for.
  it("tags the Editor and Preview tabs with agentHandles", () => {
    renderPostEditor({ view: "edit" });
    expect(document.querySelector('[data-agent-element="post-view-edit"]')).toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="post-view-preview"]')).toBeInTheDocument();
  });
});

/**
 * Preview width toggle (2026-09-22 owner ask) — the shared `DevicePreviewToggle`/`DevicePreviewFrame`
 * the Pages editor already had. Device state is local view state in `PostEditor` (not the injected
 * controller), so a real click re-renders the iframe's scaler at the new width under this DI seam.
 */
describe("Preview width toggle", () => {
  it("is absent on the Editor tab", () => {
    renderPostEditor({ view: "edit" });
    expect(screen.queryByRole("group", { name: "Preview width" })).not.toBeInTheDocument();
  });

  it("shows on the Preview tab, Desktop pressed at 1280px", () => {
    renderPostEditor({ view: "preview" });
    expect(screen.getByRole("group", { name: "Preview width" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Desktop" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1280px")).toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="post-preview-width-mobile"]')).toBeInTheDocument();
  });

  it.each([
    ["Tablet", "834px"],
    ["Mobile", "390px"],
    ["Desktop", "1280px"],
  ])("clicking %s renders the preview iframe at %s", async (label, width) => {
    const user = userEvent.setup();
    renderPostEditor({ view: "preview" });
    if (label === "Desktop") await user.click(screen.getByRole("button", { name: "Mobile" }));
    await user.click(screen.getByRole("button", { name: label }));
    const scaler = screen.getByTitle("Post preview").parentElement as HTMLElement;
    expect(scaler).toHaveClass("page-preview-scaler");
    expect(scaler.style.width).toBe(width);
    expect(screen.getByRole("button", { name: label })).toHaveAttribute("aria-pressed", "true");
  });

  it("scales every preview branch, including the pending-content form POST iframe", async () => {
    const user = userEvent.setup();
    renderPostEditor({ view: "preview", status: "draft", contentDirty: true });
    await user.click(screen.getByRole("button", { name: "Mobile" }));
    const iframe = screen.getByTitle("Post preview");
    expect(iframe).toHaveAttribute("name", "post-preview-pending-p1");
    expect((iframe.parentElement as HTMLElement).style.width).toBe("390px");
  });
});

/**
 * Preview fullscreen, Level 1 (2026-09-15) — `ADS-memory/.local-artifacts/handoffs/
 * 2026-09-15-preview-fullscreen-PLAN.md` §1.4, as revised by `a380c716`. `previewExpanded`/
 * `togglePreviewExpanded` themselves are `usePostEditor`'s own state (covered in
 * `use-post-editor.hooks.unit.test.tsx`); these tests are about `PostEditor`'s rendering decision
 * given that state, through the same DI seam the "Edit/Preview toolbar" suite above already uses.
 *
 * `a380c716` replaced TWO controls (a toolbar button labelled "Expand to full width" + the expanded
 * panel's own "Exit full width" header button) with ONE translucent control floating on the preview
 * itself, `.post-preview-fab`, rendered in the same place in BOTH states. That is the whole point of
 * the change and the property this suite exists to defend: the way out is always visible. An earlier
 * overlay attempt was killed by an operator who could not see how to get back.
 *
 * Queried by accessible name rather than class wherever the name IS the contract — it is what both
 * an operator's screen reader and `page.find_elements` read to tell which way the toggle goes. The
 * class is asserted only where the class itself is load-bearing (`.post-preview-surface` is the
 * `position: relative` ancestor the fab's `position: absolute` resolves against, see `editor.css`).
 */
describe("Preview fullscreen — Level 1 expand toggle", () => {
  it("renders no fullscreen control in Editor view — expanding only makes sense for the rendered preview", () => {
    renderPostEditor({ view: "edit" });
    expect(screen.queryByRole("button", { name: "Show full screen" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Exit full screen" })).not.toBeInTheDocument();
    expect(document.querySelector(".post-preview-fab")).not.toBeInTheDocument();
  });

  it("renders the fullscreen control on the preview while collapsed", () => {
    renderPostEditor({ view: "preview", previewExpanded: false });
    expect(screen.getByRole("button", { name: "Show full screen" })).toHaveClass("post-preview-fab");
  });

  it("clicking the collapsed control calls togglePreviewExpanded", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ view: "preview", previewExpanded: false });
    await user.click(screen.getByRole("button", { name: "Show full screen" }));
    expect(ctrl.togglePreviewExpanded).toHaveBeenCalledTimes(1);
  });

  // The regression `a380c716` exists to prevent: the previous shape hid the toggle once expanded and
  // relied on a separate header button to get back. If this test ever fails because the control is
  // absent while expanded, the operator is trapped in a full-screen panel with no visible exit.
  it("renders the SAME control while expanded — the way out is always on screen", () => {
    renderPostEditor({ view: "preview", previewExpanded: true });
    expect(screen.getByRole("button", { name: "Exit full screen" })).toHaveClass("post-preview-fab");
  });

  it("clicking the expanded control calls togglePreviewExpanded", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ view: "preview", previewExpanded: true });
    await user.click(screen.getByRole("button", { name: "Exit full screen" }));
    expect(ctrl.togglePreviewExpanded).toHaveBeenCalledTimes(1);
  });

  it("Escape inside the expanded preview iframe calls togglePreviewExpanded, including after a frame load", async () => {
    const { ctrl, unmount } = renderPostEditor({ view: "preview", status: "draft", previewExpanded: true });
    const iframe = screen.getByTitle("Post preview") as HTMLIFrameElement;
    const frameDocument = iframe.contentDocument!;
    const input = frameDocument.createElement("input");
    frameDocument.body.append(input);
    input.focus();
    expect(document.activeElement).toBe(iframe);
    expect(frameDocument.activeElement).toBe(input);

    const user = userEvent.setup({ document: frameDocument });
    await user.keyboard("{Escape}");
    expect(ctrl.togglePreviewExpanded).toHaveBeenCalledTimes(1);

    fireEvent.load(iframe);
    await user.keyboard("{Escape}");
    expect(ctrl.togglePreviewExpanded).toHaveBeenCalledTimes(2);

    unmount();
    await user.keyboard("{Escape}");
    expect(ctrl.togglePreviewExpanded).toHaveBeenCalledTimes(2);
  });

  // One control, two directions: the ONLY thing distinguishing them is the accessible name (the glyph
  // is `aria-hidden`). Both an operator on a screen reader and an agent reading `page.find_elements`
  // depend on this to know which way the toggle goes, so assert the names are mutually exclusive
  // rather than merely present.
  it("names the control for the direction it goes, and never both ways at once", () => {
    const collapsed = renderPostEditor({ view: "preview", previewExpanded: false });
    expect(screen.getByRole("button", { name: "Show full screen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Exit full screen" })).not.toBeInTheDocument();
    collapsed.unmount();

    renderPostEditor({ view: "preview", previewExpanded: true });
    expect(screen.getByRole("button", { name: "Exit full screen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show full screen" })).not.toBeInTheDocument();
  });

  // Esc is the second way out (`usePostEditor`'s own key handler). The tooltip is where an operator
  // who found the icon learns that, so it is part of the shipped contract, not decoration.
  it("advertises Esc in the expanded control's tooltip", () => {
    renderPostEditor({ view: "preview", previewExpanded: true });
    expect(screen.getByRole("button", { name: "Exit full screen" })).toHaveAttribute(
      "title",
      "Exit full screen (Esc)",
    );
  });

  it("collapsed view renders the preview pane with no .post-preview-expanded wrapper", () => {
    renderPostEditor({ view: "preview", previewExpanded: false });
    expect(document.querySelector(".post-preview-expanded")).not.toBeInTheDocument();
    expect(screen.getByTitle("Post preview")).toBeInTheDocument();
  });

  it("expanded view wraps the pane AND the control in .post-preview-expanded", () => {
    renderPostEditor({ view: "preview", previewExpanded: true });
    const wrapper = document.querySelector(".post-preview-expanded");
    expect(wrapper).toBeInTheDocument();
    expect(wrapper?.querySelector('[title="Post preview"]')).not.toBeNull();
    expect(wrapper?.contains(screen.getByRole("button", { name: "Exit full screen" }))).toBe(true);
  });

  // `.post-preview-surface` is the fab's positioning ancestor (`position: relative` in `editor.css`).
  // Hoist the fab out of it and `position: absolute; top/right` resolves against some far outer box
  // instead — the icon lands somewhere unrelated on screen, which jsdom cannot see. Pinning the
  // nesting is the part of that contract a unit test CAN hold.
  it("nests the control inside .post-preview-surface — its positioning ancestor — in both states", () => {
    const collapsed = renderPostEditor({ view: "preview", previewExpanded: false });
    expect(screen.getByRole("button", { name: "Show full screen" }).parentElement).toHaveClass(
      "post-preview-surface",
    );
    collapsed.unmount();

    renderPostEditor({ view: "preview", previewExpanded: true });
    expect(screen.getByRole("button", { name: "Exit full screen" }).parentElement).toHaveClass(
      "post-preview-surface",
    );
  });

  // Exactly ONE, never two. The old shape mounted two separate buttons sharing this handle and was
  // safe only because they were mutually exclusive; the current shape renders one element in both
  // states. A second copy would make `page.click` ambiguous for the assistant.
  it.each<[string, boolean]>([
    ["collapsed", false],
    ["expanded", true],
  ])("tags exactly one post-preview-expand agentHandle while %s", (_label, previewExpanded) => {
    renderPostEditor({ view: "preview", previewExpanded });
    expect(document.querySelectorAll('[data-agent-element="post-preview-expand"]')).toHaveLength(1);
  });
});

/**
 * Slug-collision override, tri-state (2026-08-15) — a two-state checkbox can no longer represent
 * `overridesThemePage`'s three real states (`null`/`true`/`false`), so the control became a
 * `<select>`. These pin the value<->option mapping and the copy change (the notice used to claim the
 * theme page wins by default, which is now false) — nothing here exercises `usePostEditor` itself
 * (that hook's own tri-state plumbing is covered by `use-post-editor.hooks.unit.test.tsx`), only that
 * `PostEditor` renders and drives the control correctly for a given controller state.
 */
describe("Slug-collision override (tri-state)", () => {
  it("renders nothing when there is no slug collision", () => {
    renderPostEditor({ hasSlugCollision: false });
    expect(document.querySelector('[data-agent-element="post-override-theme-page"]')).not.toBeInTheDocument();
  });

  it("selects 'Use the default' when overridesThemePage is null (never decided)", () => {
    renderPostEditor({ hasSlugCollision: true, overridesThemePage: null });
    const select = document.querySelector('[data-agent-element="post-override-theme-page"]') as HTMLSelectElement;
    expect(select).toBeInTheDocument();
    expect(select.value).toBe("default");
    // The copy must no longer claim the theme page wins by default — that became false 2026-08-15.
    expect(screen.getByText(/this post is shown at that url instead of the theme's page/i)).toBeInTheDocument();
  });

  it("selects 'Always show this post' when overridesThemePage is explicitly true", () => {
    renderPostEditor({ hasSlugCollision: true, overridesThemePage: true });
    const select = document.querySelector('[data-agent-element="post-override-theme-page"]') as HTMLSelectElement;
    expect(select.value).toBe("post");
  });

  it("selects \"Always show the theme's page\" when overridesThemePage is explicitly false", () => {
    renderPostEditor({ hasSlugCollision: true, overridesThemePage: false });
    const select = document.querySelector('[data-agent-element="post-override-theme-page"]') as HTMLSelectElement;
    expect(select.value).toBe("theme");
  });

  it("choosing 'Use the default' calls setOverridesThemePage(null), not false", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ hasSlugCollision: true, overridesThemePage: true });
    await user.selectOptions(
      document.querySelector('[data-agent-element="post-override-theme-page"]') as HTMLSelectElement,
      "default"
    );
    expect(ctrl.setOverridesThemePage).toHaveBeenCalledWith(null);
  });

  it("choosing 'Always show this post' calls setOverridesThemePage(true)", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ hasSlugCollision: true, overridesThemePage: null });
    await user.selectOptions(
      document.querySelector('[data-agent-element="post-override-theme-page"]') as HTMLSelectElement,
      "post"
    );
    expect(ctrl.setOverridesThemePage).toHaveBeenCalledWith(true);
  });

  it("choosing \"Always show the theme's page\" calls setOverridesThemePage(false)", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ hasSlugCollision: true, overridesThemePage: null });
    await user.selectOptions(
      document.querySelector('[data-agent-element="post-override-theme-page"]') as HTMLSelectElement,
      "theme"
    );
    expect(ctrl.setOverridesThemePage).toHaveBeenCalledWith(false);
  });
});

/**
 * Header wiring — the back-link's `confirmLeave()` guard, and the status select — driven through the
 * same `renderPostEditor`/DI-seam convention the two describe blocks above already establish, rather
 * than a `fetch`-mocked full render: this is about `PostEditorHeader`'s own click/change wiring, not
 * `usePostEditor`'s internals.
 */
describe("Header — back-link confirmLeave guard and status select", () => {
  it("does not prevent the back-link navigation when confirmLeave() returns true", async () => {
    const confirmLeave = vi.fn(() => true);
    renderPostEditor({ confirmLeave });
    const link = screen.getByRole("link", { name: /posts/i });

    const notPrevented = fireEvent.click(link);

    expect(confirmLeave).toHaveBeenCalledTimes(1);
    expect(notPrevented).toBe(true); // event.preventDefault() was NOT called
  });

  it("prevents the back-link navigation when confirmLeave() returns false", async () => {
    const confirmLeave = vi.fn(() => false);
    renderPostEditor({ confirmLeave });
    const link = screen.getByRole("link", { name: /posts/i });

    const notPrevented = fireEvent.click(link);

    expect(confirmLeave).toHaveBeenCalledTimes(1);
    expect(notPrevented).toBe(false); // event.preventDefault() WAS called
  });

  it("changing the status select calls setStatus with the new value", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ status: "draft" });

    const statusSelect = document.querySelector('[data-agent-element="post-status"]') as HTMLSelectElement;
    expect(statusSelect).toBeInTheDocument();
    await user.selectOptions(statusSelect, "published");

    expect(ctrl.setStatus).toHaveBeenCalledWith("published");
  });

  it("gives the status select a translated accessible name", () => {
    renderPostEditor({ t: (key: string) => (key === "Status" ? "Estado" : key) });

    expect(screen.getByRole("combobox", { name: "Estado" })).toHaveAttribute("data-agent-element", "post-status");
  });
});

/**
 * The template picker's `<label>` used to wrap only its own visually-hidden text, never the
 * `<select>`, so screen readers announced an unnamed combobox (same gap 1639f7a10 closed for the
 * status select). Both branches — real templates and the disabled "no templates" control — are
 * pinned, plus a whole-screen sweep so the next unnamed control fails here too.
 */
describe("Accessible names", () => {
  const spanish = (key: string) => ({ Template: "Plantilla" })[key] ?? key;

  it("names the template select when the theme declares templates", () => {
    renderPostEditor({ availableTemplates: ["post.html"], templateChoice: "post.html", t: spanish });

    expect(screen.getByRole("combobox", { name: "Plantilla" })).toHaveAttribute("data-agent-element", "post-template-choice");
  });

  it("names the disabled template select when the theme declares none", () => {
    renderPostEditor({ availableTemplates: [], t: spanish });

    expect(screen.getByRole("combobox", { name: "Plantilla" })).toBeDisabled();
  });

  it("names the rich-text body", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));
    await renderRealPostEditor();

    expect(screen.getByRole("textbox", { name: "Content" })).toHaveClass("ProseMirror");
  });

  it("leaves no form control on the real edit screen without an accessible name", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST }));
    await renderRealPostEditor();

    const controls = document.body.querySelectorAll<HTMLElement>(
      "input:not([type=hidden]), select, textarea, button, [contenteditable=true]",
    );
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control, control.outerHTML.slice(0, 160)).toHaveAccessibleName();
  });
});

describe("Title and slug fields — typing calls setTitle/setSlug", () => {
  it("typing in the title field calls setTitle with the field's new value", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ title: "Hello world" });

    await user.type(screen.getByLabelText("Post title"), "!");

    expect(ctrl.setTitle).toHaveBeenCalledWith({ next: "Hello world!" });
  });

  it("typing in the slug field calls setSlug with the field's new value", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ slug: "hello-world" });

    await user.type(screen.getByLabelText("URL slug"), "x");

    expect(ctrl.setSlug).toHaveBeenCalledWith({ value: "hello-worldx" });
  });
});

describe("Template picker — theme with zero templates", () => {
  it("renders a disabled 'no templates for this theme' select instead of hiding the row", () => {
    renderPostEditor({ availableTemplates: [] });

    const select = templateSelect();
    expect(select).toBeDisabled();
    expect(select).toHaveTextContent(/no templates for this theme/i);
  });
});

/**
 * Standing-draft autosave — the STALE-BASIS notice (2026-09-06). Distinct from the recovery banner
 * (`recoverableDraft`, work found parked from a PREVIOUS session) and from `PostVersionConflictBanner`
 * (an explicit Save the server rejected): this one reports that BACKGROUND autosaving has stopped
 * for the session happening right now. `usePostEditor` decides when (`autosaveStaleBasis`) and
 * `rules.ts` decides what it says; this proves the component renders it at all, which is precisely
 * the gap that existed — the shared hook recorded the refusal and no editor consumed it, so the
 * operator was told nothing until they reloaded.
 *
 * Mirrors `features/pages/__tests__/PageEditor.unit.test.tsx`'s identical suite: both editors share
 * the hook, so a notice in only one of them leaves the other silently dropping work.
 */
describe("standing-draft autosave stale-basis notice", () => {
  const STALE = {
    baseVersion: 3,
    draft: {
      bodyFormat: "doc" as const,
      bodyJson: { type: "doc", content: [] },
      title: "Still being typed",
      slug: "hello-world",
      baseVersion: 3,
    },
  };

  it("renders nothing while autosave is healthy", () => {
    renderPostEditor({ autosaveStaleBasis: null });
    expect(screen.queryByText(/someone else saved this/i)).not.toBeInTheDocument();
  });

  it("tells the operator autosaving has paused, their work is unsaved, and it is still in the editor", () => {
    renderPostEditor({ autosaveStaleBasis: STALE });
    const notice = screen.getByText(/someone else saved this while you were editing/i);
    expect(notice).toHaveTextContent(/version 3/);
    expect(notice).toHaveTextContent(/autosaving has paused/i);
    expect(notice).toHaveTextContent(/were NOT saved/);
    expect(notice).toHaveTextContent(/still here in the editor/i);
  });

  /** Deliberately no Dismiss, and deliberately no Reload button — see `PostAutosaveStaleBanner`'s
   *  own doc. This asserts the absence, because "add a Dismiss" is the obvious next change and it
   *  would put the operator back in the silent state this whole fix exists to end. */
  it("offers no button that could silence it or discard the operator's text", () => {
    renderPostEditor({ autosaveStaleBasis: STALE });
    const region = document.querySelector('[data-agent-element="post-autosave-stale"]');
    expect(region).not.toBeNull();
    expect(region!.querySelectorAll("button")).toHaveLength(0);
  });

  /** UI check 2026-10-31: an assistant save while the operator had unsaved edits stacked this
   *  notice on top of "Changed outside the editor" — one event, two banners. The outside-change
   *  banner names the same moved version and carries the remedy, so it shows alone; this one
   *  returns if the operator keeps their edits and autosaving is still paused. */
  it("yields to the outside-change notice, which reports the same moved version with its choices", () => {
    renderPostEditor({ autosaveStaleBasis: STALE, pendingExternalVersion: 4 });
    expect(document.querySelector('[data-agent-element="post-autosave-stale"]')).toBeNull();
    expect(screen.getByText(/changed outside the editor/i)).toBeInTheDocument();
  });
});

describe("Content analysis", () => {
  it("mounts the card with the loaded post and the editor's live title and body", () => {
    renderPostEditor({ title: "Unsaved title", bodyJson: { type: "doc", content: [] } });
    expect(screen.getByTestId("content-analysis")).toHaveTextContent('p1@1:Unsaved title:{"type":"doc","content":[]}');
  });

  it("is not mounted before the post loads", () => {
    renderPostEditor({ post: null });
    expect(screen.queryByTestId("content-analysis")).not.toBeInTheDocument();
  });
});

describe("Categories & Tags", () => {
  it("mounts the shared box for the open post, by its kind and id", () => {
    renderPostEditor();
    expect(screen.getByTestId("term-picker")).toHaveTextContent("post/p1");
  });

  it("tags a page opened here as a page", () => {
    renderPostEditor({ post: DRAFT_PAGE as AdminPost });
    expect(screen.getByTestId("term-picker")).toHaveTextContent("page/pg1");
  });

  it("is not mounted before the post loads", () => {
    renderPostEditor({ post: null });
    expect(screen.queryByTestId("term-picker")).not.toBeInTheDocument();
  expect(screen.queryByTestId("content-analysis")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "view ↗" })).not.toBeInTheDocument();
  });
});

describe("title keys, save errors and an unset template (injected controller)", () => {
  it("Enter in the single-line title is swallowed, while other keys type normally", () => {
    renderPostEditor();
    const title = screen.getByLabelText("Post title");
    expect(fireEvent.keyDown(title, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(title, { key: "a" })).toBe(true);
  });

  it("shows the controller's save error beside the actions", () => {
    const { container } = renderPostEditor({ error: "Save failed: server offline" });
    expect(container.querySelector(".save-error")).toHaveTextContent("Save failed: server offline");
  });

  it("shows the empty choice in the template picker while no template is set", () => {
    renderPostEditor({ availableTemplates: ["blog-post.html"], templateChoice: null });
    expect(templateSelect()).toHaveValue("");
  });
});


describe("external-change notice", () => {
  it("stays hidden without a pending outside revision", () => {
    renderPostEditor({ pendingExternalVersion: null });
    expect(screen.queryByText(/changed outside the editor/i)).not.toBeInTheDocument();
  });

  it("translates the shared notice and wires both choices", async () => {
    const user = userEvent.setup();
    const { ctrl } = renderPostEditor({ pendingExternalVersion: 4, t: (key) => `T:${key}` });
    // Jini 0.7.50 words the post notice as "This post changed outside the editor…" (its dictionary carries it in every locale).
    expect(screen.getByText("T:This post changed outside the editor. Loading the latest version discards your unsaved edits.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /load latest/i }));
    expect(ctrl.loadExternalChange).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /keep my edits/i }));
    expect(ctrl.dismissExternalChange).toHaveBeenCalledTimes(1);
  });
});

// A local draft has no server id: never mount an empty-id taxonomy or preview request.
it("an unsaved post asks for Save before preview and hides persisted-only taxonomy", () => {
  renderPostEditor({ post: { ...DRAFT_POST, id: "", version: 0 }, view: "preview" });
  expect(screen.getByRole("status")).toHaveTextContent("Save this post to preview it.");
  expect(screen.queryByTitle("Post preview")).not.toBeInTheDocument();
  expect(screen.queryByTestId("term-picker")).not.toBeInTheDocument();
  expect(screen.queryByTestId("content-analysis")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "view ↗" })).not.toBeInTheDocument();
});

it("typing in a new post then clicking Save creates the edited document once", async () => {
  const port = createFakePostEditorPort();
  const create = vi.spyOn(port, "createPost");
  const update = vi.spyOn(port, "updatePost");
  const navigate = vi.fn();
  function useLocalEditor({ postId }: { postId: string }) { return usePostEditor({ postId, deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: key => key } }); }
  render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="" usePostEditorHook={useLocalEditor} />);
  const title = await screen.findByLabelText("Post title");
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(title, { target: { value: "My first post" } });
  expect(create).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: "My first post", bodyJson: expect.objectContaining({ type: "doc" }) }));
  expect(update).not.toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledWith("/posts/my-first-post", { replace: true });
  expect(screen.getByTestId("term-picker")).toHaveTextContent("post/created-post-1");
  expect(screen.getByTestId("content-analysis")).toHaveTextContent("created-post-1@1:My first post");
  // Jini 0.7.50 offers the public "view" link only for a live post; a first save is a draft, which answers 404 there.
  expect(screen.queryByRole("link", { name: "view ↗" })).not.toBeInTheDocument();
});

it("a local preview reveals the server frame and saved panels when the first Save supplies an id", () => {
  const ctrl = postController({ post: { ...DRAFT_POST, id: "", version: 0 }, view: "preview" });
  const usePostEditorHook = () => ctrl;
  const { rerender } = render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="" usePostEditorHook={usePostEditorHook} />);
  expect(screen.getByRole("status")).toHaveTextContent("Save this post to preview it.");
  expect(screen.queryByTitle("Post preview")).not.toBeInTheDocument();
  expect(screen.queryByTestId("term-picker")).not.toBeInTheDocument();
  expect(screen.queryByTestId("content-analysis")).not.toBeInTheDocument();
  ctrl.post = DRAFT_POST;
  rerender(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="" usePostEditorHook={usePostEditorHook} />);
  expect(screen.queryByText("Save this post to preview it.")).not.toBeInTheDocument();
  expect(screen.getByTitle("Post preview")).toBeInTheDocument();
  expect(screen.getByTestId("term-picker")).toHaveTextContent("post/p1");
  expect(screen.getByTestId("content-analysis")).toHaveTextContent("p1@1");
  // Still a draft, so no public link (Jini 0.7.50); the published and scheduled cases are pinned below.
  expect(screen.queryByRole("link", { name: "view ↗" })).not.toBeInTheDocument();
});

it("offers the public view link only for a live post: published yes, draft or scheduled for later no", () => {
  const { unmount } = renderPostEditor({ post: { ...DRAFT_POST, status: "published" as const } as AdminPost });
  expect(screen.getByRole("link", { name: "view ↗" })).toHaveAttribute("href", "/hello-world");
  unmount();
  const scheduled = renderPostEditor({ post: { ...DRAFT_POST, status: "published" as const, publishAt: "2999-01-01T00:00:00.000Z" } as AdminPost });
  expect(screen.queryByRole("link", { name: "view ↗" })).not.toBeInTheDocument();
  scheduled.unmount();
  renderPostEditor({ post: DRAFT_POST as AdminPost });
  expect(screen.queryByRole("link", { name: "view ↗" })).not.toBeInTheDocument();
});

it("discarding an unsaved post describes local loss rather than moving a server row to trash", () => {
  renderPostEditor({ post: { ...DRAFT_POST, id: "", version: 0 }, confirmingDelete: true });
  const dialog = screen.getByRole("dialog", { name: "Discard post?" });
  expect(within(dialog).getByText("Discard this unsaved post?")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Discard" })).toBeInTheDocument();
  expect(within(dialog).queryByText(/trash/i)).not.toBeInTheDocument();
});

it("uses localized history command names without shortcut glyphs", async () => {
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes("namespace=core.language")
      ? Promise.resolve(jsonResponse({ data: [{ key: "locale", value: "es" }] }))
      : original(input, init));
  fetchMock.mockResolvedValueOnce(jsonResponse({ post: DRAFT_POST_WITH_BODY_TEXT }));
  render(<PostEditor routeKeys={createPostEditorRouteKeyStore()} postId="p1" />);
  expect(await screen.findByTitle("Deshacer (⌘Z)")).toHaveAccessibleName("Deshacer");
  expect(screen.getByTitle("Rehacer (⌘⇧Z)")).toHaveAccessibleName("Rehacer");
});
