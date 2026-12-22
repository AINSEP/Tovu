import { PostAutosaveRecoveryBanner } from "@jini-ai/admin/posts/editor/notices/PostAutosaveRecoveryBanner";
import { LoadFailed } from "../../components/LoadFailed/LoadFailed";
import { translateAdminNavLabel } from "../../lib/admin-nav-i18n";
import { PostAutosaveStaleBanner } from "@jini-ai/admin/posts/editor/notices/PostAutosaveStaleBanner";
import { PostVersionConflictBanner } from "@jini-ai/admin/posts/editor/notices/PostVersionConflictBanner";
import { PageExternalChangeBanner } from "@jini-ai/cms/react/pages/PageExternalChangeBanner";
import { standingDraftRecoveryMessage } from "@jini-ai/ui/panel-kit";
import { pageExternalChangeBindings } from "../pages/page-external-change-bindings";
import { Icon } from "@jini-ai/ui";
import { siteUrl } from "../../lib/site-url";
import { VIEW_TABS } from "@jini-ai/admin/posts/view-tabs";
import { resolveTabBarTabIndex } from "@jini-ai/ui/tab-strip";
import { DevicePreviewToggle } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreviewToggle";
import { DevicePreviewFrame } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreviewFrame";
import { usePreviewPaneWidth } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreview.hooks";
import { PAGE_PREVIEW_IFRAME_SANDBOX } from "@jini-ai/admin/pages/page-editor-rules";
import { usePostPreviewIframeEscape } from "@jini-ai/admin/posts/hooks/use-post-editor-ui.hooks";
import { useThemePreviewFrame } from "../themes/hooks/use-theme-preview-refresh.hooks";
import { PostEditorToolbarEnd } from "./editor/header/PostEditorToolbarEnd";
import { resolvePostPreviewBranches } from "@jini-ai/cms/react/posts/post-editor-rules";
import { useCallback } from "react";
import { ConfirmDialog } from "@jini-ai/admin/react";
import type { PostEditorRouteKeyStore } from "@jini-ai/admin/posts/post-editor-route-key";

import { PostEditorActions } from "@jini-ai/cms/react/posts/editor/header/PostEditorActions";
import { PostEditorHeader } from "@jini-ai/cms/react/posts/editor/header/PostEditorHeader";
import { PostEditorSlugCollisionWarning } from "@jini-ai/cms/react/posts/editor/notices/PostEditorSlugCollisionWarning";
import { PostEditorNotices } from "@jini-ai/cms/react/posts/editor/notices/PostEditorNotices";
import { PostPreview } from "@jini-ai/cms/react/posts/editor/preview/PostPreview";
import { PostEditorTemplateModalGate } from "@jini-ai/admin/posts/editor/template/PostEditorTemplateModalGate";
import { PostEditorViewBar } from "@jini-ai/cms/react/posts/editor/view-bar/PostEditorViewBar";
import { PostDeleteConfirmDialog } from "@jini-ai/admin/posts/editor/PostDeleteConfirmDialog";
import { PostEditorBody } from "./editor/PostEditorBody";
import { PostSavedPanels } from "./editor/PostSavedPanels";
import { useWiredPostEditor } from "./hooks/use-post-editor.hooks";
import { usePostEditorScreen } from "./hooks/use-post-editor-screen.hooks";
import { PostCoverImage } from "@jini-ai/cms/react/posts/PostCoverImage";
import { PostSettingsDialog } from "@jini-ai/admin/posts/PostSettingsDialog";
import { postCoverBindings, useWiredPostFeaturedImage } from "./hooks/post-cover-host.hooks";
import { overridesThemePageFromSelectValue, overridesThemePageSelectValue } from "@jini-ai/cms/react/posts/post-editor-input.rules";
import { agentHandle } from "@jini-ai/core/agent-handles";

type ViewTabRow = { readonly key: string; readonly label: string };
/** The view bar's tabs are keyed by `key`; the shared TabBar roving-index rule reads `id`. */
const resolveViewTabIndex = ({ tabs, activeId, tab }: { tabs: readonly ViewTabRow[]; activeId: string; tab: ViewTabRow }): number =>
  resolveTabBarTabIndex({ tabs: tabs.map(row => ({ id: row.key, label: row.label })), activeId, tab: { id: tab.key, label: tab.label } });


/**
 * @file The post/page editor screen — markup only.
 *
 * State, the TipTap instance, the load effect, save, delete, and the dirty guard all live in
 * `hooks/use-post-editor.hooks.ts`. The drop handler and the `data:` URL reader moved to `rules.ts`
 * as pure functions, where they can be driven with a fake `EditorView` instead of a real editor and
 * a real drag gesture.
 *
 * What stays: the root composition — the regions in their on-screen order. The hooks and the per-region
 * prop bundles live in `hooks/use-post-editor-screen.hooks.ts`; each region is a component under `editor/`.
 *
 * Shared between posts and pages via the same `/admin/posts/{id}` route — see `Pages.tsx`'s file
 * header. `post.kind` drives the display copy and the back-link target only.
 */

const slugCollisionBindings = {
  agentHandle,
  overridesThemePageSelectValue,
  overridesThemePageFromSelectValue,
  copy: {
    warning: "This post's slug matches one of the active theme's own pages. By default, this post is shown at that URL instead of the theme's page.",
    field: "Which page wins at this URL",
    defaultOption: "Use the default (currently: this post)",
    postOption: "Always show this post",
    themeOption: "Always show the theme's page",
    regionAgentLabel: "This post's slug is also claimed by the active theme's own page — choose which one wins",
    fieldAgentLabel:
      "Which page is shown at this shared URL: the default (currently this post), always this post " +
      "regardless of future default changes, or always the active theme's own same-slug page.",
  },
};

interface PostEditorProps {
  /** The host composition's route-key store, the same instance `panels.tsx` keys `<PostEditor>` with. */
  routeKeys: PostEditorRouteKeyStore;
  /** Persisted id/slug, or an empty string for the local working copy before first Save. */
  postId: string;
  /**
   * Dependency injection seam for tests — same convention as `Posts.tsx`'s `usePostsHook` and
   * `@jini-ai/ui`'s `useCustomSelect`.
   *
   * Defaulted to the real hook, so `panels.tsx` passes nothing. A stub lets a test render the
   * header, the status select, the Publish/Save branch and the confirm dialog without mounting
   * TipTap or serving a post — the existing suite currently has to stand up both.
   */
  usePostEditorHook?: typeof useWiredPostEditor;
  /**
   * The root composition's own hook (state → per-region prop bundles), injected like `usePostEditorHook`
   * so a test can hand the root a ready-made screen state without driving the controller beneath it.
   * Defaulted to the real hook; `usePostEditorHook` is still forwarded into it.
   */
  usePostEditorScreenHook?: typeof usePostEditorScreen;
}

/** The editor never mounted, so this keeps a page title over the failure. */
function PostLoadFailed({ error }: { error: string }) {
  return (
    <div className="page">
      <div className="page-header">
        <div className="page-header-text">
          <h1 className="page-title">{translateAdminNavLabel({ locale: document.documentElement.lang || "en", key: "Posts" })}</h1>
        </div>
      </div>
      <LoadFailed message="Couldn't load this post." detail={error} requestPath="/posts/" />
    </div>
  );
}

export function PostEditor({ postId, routeKeys, usePostEditorHook = useWiredPostEditor, usePostEditorScreenHook = usePostEditorScreen }: PostEditorProps) {
  const boundEditorHook = useCallback((input: { postId: string }, options: Record<string, never> = {}) => usePostEditorHook({ ...input, routeKeys }, options), [usePostEditorHook, routeKeys]);
  const screen = usePostEditorScreenHook({ postId, usePostEditorHook: boundEditorHook });
  if (screen.status === "error") return <PostLoadFailed error={screen.error} />;
  if (screen.status === "loading") return <div className="notice">{screen.t("Loading editor…")}</div>;
  const { view, t } = screen;

  return (
    <div className="page content-editor-page">
      <PostEditorHeader {...screen.header} Icon={Icon} siteUrl={siteUrl} />

      <PostEditorNotices {...screen.notices} PostAutosaveRecoveryBanner={PostAutosaveRecoveryBanner} PostAutosaveStaleBanner={PostAutosaveStaleBanner} PostVersionConflictBanner={PostVersionConflictBanner} PageExternalChangeBanner={PageExternalChangeBanner} standingDraftRecoveryMessage={standingDraftRecoveryMessage} pageExternalChangeBindings={pageExternalChangeBindings} />
      {/* Edit/Preview toolbar and the template picker — see `PostEditorViewBar`. */}
      <PostEditorViewBar {...screen.viewBar} DevicePreviewToggle={DevicePreviewToggle} viewTabs={VIEW_TABS} resolveTabBarTabIndex={resolveViewTabIndex} PostEditorToolbarEnd={PostEditorToolbarEnd} />

      {/* Directly under the toolbar, not in the header — see `PostEditorActions`' own doc. Placed
          ABOVE the slug-collision warning so the row keeps the position the owner asked for
          (immediately below the toolbar) whether or not that conditional notice is showing. */}
      <PostEditorActions {...screen.actions} Icon={Icon} />
      {/* Author, scheduled publishing and featured image (2026-10-05) used to be two rows here; they
          moved into the gear's modal (owner, 2026-10-10). The featured image left the modal again
          for the cover slot above the title (owner, 2026-10-11). */}
      <PostSettingsDialog {...screen.settings} />
      {/* Slug-collision override — see `PostEditorSlugCollisionWarning`'s own doc for the tri-state
          contract and history this extracts. */}
      <PostEditorSlugCollisionWarning {...screen.slugCollision} {...slugCollisionBindings} />
      {view === "preview" ? (
        // `bodyJson`/`templatePreviewUrl`/`previewFormRef`/`previewFormTarget` come straight off the
        // hook now (2026-08-14) — see `use-post-editor.hooks.ts`'s own docs on each for why they
        // moved out of this component. `editor` itself is no longer needed here (2026-09-11 — the
        // raw editor-buffer fallback that used to read `editor.getHTML()` was removed, see
        // `PostPreview`'s own doc).
        <PostPreview {...screen.preview} DevicePreviewFrame={DevicePreviewFrame} usePreviewPaneWidthHook={usePreviewPaneWidth} resolvePostPreviewBranches={resolvePostPreviewBranches} sandbox={PAGE_PREVIEW_IFRAME_SANDBOX} usePostPreviewIframeEscapeHook={usePostPreviewIframeEscape} useThemePreviewFrameHook={useThemePreviewFrame} />
      ) : (
        <PostEditorBody {...screen.body} cover={<PostCoverImage {...screen.cover} bindings={postCoverBindings} useFeaturedImage={useWiredPostFeaturedImage} />} />
      )}
      <PostSavedPanels {...screen.savedPanels} />
      {/* Save with nothing changed (owner, 2026-10-10): a warning, not a disabled button. "Save anyway"
          still sends the content; the server writes nothing if it really is identical. */}
      <ConfirmDialog
        open={screen.unchangedSave.open}
        agentHandle="post-save-unchanged-confirm"
        title={t("Nothing changed")}
        body={<p>{t("Nothing has changed since the last save. Save anyway?")}</p>}
        confirmLabel={t("Save anyway")}
        pending={screen.unchangedSave.pending}
        onConfirm={screen.unchangedSave.onConfirm}
        onCancel={screen.unchangedSave.onCancel}
      />
      <PostDeleteConfirmDialog {...screen.deleteDialog} />
      {/* See `PostEditorTemplateModalGate`'s own doc for why this is conditionally mounted rather
          than always-mounted-with-`open`, and why all three conditions are re-checked here. */}
      <PostEditorTemplateModalGate {...screen.templateGate} />
    </div>
  );
}
