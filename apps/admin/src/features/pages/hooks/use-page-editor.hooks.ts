import { bindPageEditorHostHooks } from "@jini-ai/admin/pages/hooks/page-editor-host.hooks";
import { useFetchMutation, useCachedLoader, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useDirtyGuard, useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { embedMarkerTarget, parseEmbedMarkerConfig } from "@jini-ai/cms/widgets/markers";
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

export const { usePageEditor, useWiredPageEditor } = bindPageEditorHostHooks({
  hooks: {
    useCachedLoader, useInvalidate, useFetchMutation, useLocaleHook: useAdminLocale,
    useDirtyGuard, useSettlementGeneration, useStandingDraftAutosave,
    useWiredInteractiveEditorFlush, useWiredEditorHtmlJump, useThemeCanvasStyling,
  },
  deps: {
    port: defaultPageEditorPort, themeCanvasPort: defaultThemeCanvasPort, t,
    HOME_PAGE_HANDLE, PAGES_RESOURCE, pageAdminPath, resolveCanvasTemplateChoice, isDevMode: import.meta.env.DEV,
    writePage, PageBodyWriteError, applySavedPage, applySaveFailure, readVersionConflict,
    embedMarkerTarget, parseEmbedMarkerConfig, setTimeout, clearTimeout, document, window,
  },
  navigate,
});
