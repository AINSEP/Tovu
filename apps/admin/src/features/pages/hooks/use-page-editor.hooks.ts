import { mintEditorRevision } from "@/lib/admin-live-content";
import { usePageLiveContent } from "./use-page-live-content.hooks";
import { bindPageEditorHostHooks } from "@jini-ai/admin/pages/hooks/page-editor-host.hooks";
import { useFetchMutation, useCachedLoader, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useDirtyGuard, useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { useDevicePreviewDevice, usePreviewPaneWidth } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreview.hooks";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { useAgentScreenEntry } from "@jini-ai/admin/shell/hooks/use-agent-screen-context.hooks";
import { useExternalEntryRefresh } from "@jini-ai/admin/shell/hooks/use-external-entry-refresh.hooks";
import { isUnexpectedServerFailure } from "@jini-ai/admin/shell/lib/server-failure";
import { unchangedSaveHandlers } from "@jini-ai/admin/shell/lib/unchanged-save-warning";
import { slugRedirectPath } from "@jini-ai/admin/shell/lib/slug-redirect-path";
import { editorTemplateOptions } from "@jini-ai/admin/shell/lib/editor-template-options.rules";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { embedMarkerTarget, parseEmbedMarkerConfig } from "@jini-ai/cms/widgets/markers";
import { derivePostSlugBase, isAutomaticPostSlug } from "@jini-ai/cms/posts/slug";
import { applySavedPage, applySaveFailure, PageBodyWriteError, writePage } from "@jini-ai/cms/react/pages/hooks/page-editor-save";
import { readVersionConflict } from "../../../lib/shell-collaborators";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useStandingDraftAutosave } from "@/hooks/use-standing-draft-autosave.hooks";
import { t } from "../page-editor-i18n";
import { useWiredEditorHtmlJump, useWiredInteractiveEditorFlush } from "./page-editor-wiring.hooks";
import { HOME_PAGE_HANDLE, pageAdminPath, PAGES_RESOURCE } from "../rules";
import { defaultPageEditorPort } from "./page-editor-dependencies.hooks";
import { defaultThemeCanvasPort } from "./theme-canvas-dependencies.hooks";
import { resolveCanvasTemplateChoice, useThemeCanvasStyling } from "./use-theme-canvas-styling.hooks";

export const { usePageEditor, useWiredPageEditor: useBoundPageEditor } = bindPageEditorHostHooks({
  hooks: {
    useDevicePreviewDevice, usePreviewPaneWidth, useAgentScreenEntry, useExternalEntryRefresh, useContentRefreshSubscription,
    useCachedLoader, useInvalidate, useFetchMutation, useLocaleHook: useAdminLocale,
    useDirtyGuard, useSettlementGeneration, useStandingDraftAutosave,
    useWiredInteractiveEditorFlush, useWiredEditorHtmlJump, useThemeCanvasStyling,
  },
  deps: {
    isUnexpectedServerFailure, unchangedSaveHandlers, slugRedirectPath, editorTemplateOptions,
    port: defaultPageEditorPort, themeCanvasPort: defaultThemeCanvasPort, t,
    HOME_PAGE_HANDLE, PAGES_RESOURCE, pageAdminPath, resolveCanvasTemplateChoice, isDevMode: import.meta.env.DEV,
    writePage, PageBodyWriteError, applySavedPage, applySaveFailure, readVersionConflict,
    embedMarkerTarget, parseEmbedMarkerConfig, setTimeout, clearTimeout, document, window,
    // Without the post-address rule the editor leaves a new draft's address as stored while the title is typed.
    derivePostSlugBase, isAutomaticPostSlug,
  },
  navigate,
});

const pageLiveContentPorts = { createTemplate: () => document.createElement("template"), newToken: () => mintEditorRevision({}) };

export function useWiredPageEditor({ routeSlug }: { routeSlug: string }, _optional = {}): ReturnType<typeof useBoundPageEditor> {
  const controller = useBoundPageEditor({ routeSlug });
  return usePageLiveContent({ controller, routeSlug }, pageLiveContentPorts);
}
