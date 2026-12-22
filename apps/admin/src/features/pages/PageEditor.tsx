import type { ComponentProps } from "react";
import { bindPageEditorHost } from "@jini-ai/admin/pages/page-editor-host";
import { DevicePreviewFrame } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreviewFrame";
import { DevicePreviewToggle } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreviewToggle";
import { DEVICE_PREVIEW_WIDTHS } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreview.hooks";
import { ViewTemplateButton } from "@jini-ai/admin/shell/components/TemplateSource/ViewTemplateButton";
import { TermPicker } from "@jini-ai/admin/screens/taxonomy/TermPicker";
import { useTermListReveal } from "@jini-ai/admin/screens/taxonomy/hooks/use-term-list-reveal.hooks";
import { standingDraftRecoveryMessage } from "@jini-ai/ui/panel-kit";
import { Icon } from "@jini-ai/ui";
import { InteractiveHtmlEditor } from "@jini-ai/canvas/adapters/grapesjs";
import { resolveTabBarTabIndex, useTabBarKeyboard } from "@jini-ai/ui/tab-strip";
import { SuggestInput } from "@jini-ai/ui/admin-widgets";
import { PageExternalChangeBanner } from "@jini-ai/cms/react/pages/PageExternalChangeBanner";
import { postPublicPath as pagePublicPath } from "@jini-ai/cms/routing/public-path";
import { pageEditorSurface } from "@jini-ai/cms/react/pages/page-editor-rules";
import { WiredThemePreviewReloadButton } from "../themes/ThemePreviewReloadButton";
import { useThemePreviewFrame } from "../themes/hooks/use-theme-preview-refresh.hooks";
import { pageExternalChangeBindings } from "./page-external-change-bindings";
import { siteUrl } from "../../lib/site-url";
import { useWiredPageEditor } from "./hooks/use-page-editor.hooks";
import { useLivePreviewEmbedIds } from "./hooks/page-editor-dependencies.hooks";
import { TemplateSourceModal } from "../../components/TemplateSource/TemplateSourceModal";
import { useWiredTermPicker } from "../taxonomy/taxonomy-wired.hooks";
import { PAGE_BODY_READ_ONLY_MESSAGE } from "./page-editor-i18n";
import { pageBodyIsReadOnly, pagePickerValue } from "./rules";

const BoundPageEditor = bindPageEditorHost({
  hooks: {
    usePageEditorHook: useWiredPageEditor, useTabBarKeyboardHook: useTabBarKeyboard,
    useThemePreviewFrameHook: useThemePreviewFrame, usePreviewEmbedIds: useLivePreviewEmbedIds, useWiredTermPicker, useTermListReveal,
  },
  kit: { DevicePreviewFrame, DevicePreviewToggle, ViewTemplateButton, TermPicker, Icon, InteractiveHtmlEditor, WiredThemePreviewReloadButton, SuggestInput, TemplateSourceModal, PageExternalChangeBanner },
  deps: {
    devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, siteUrl, pagePublicPath, pagePickerValue, resolveTabBarTabIndex, standingDraftRecoveryMessage,
    pageExternalChangeBindings, pageEditorSurface, videoLink: ({ id }) => `https://www.youtube.com/watch?v=${id}`, isDevMode: import.meta.env.DEV,
  },
});

function ignoreViewChange() {}

export function PageEditor({ usePageEditorHook = useWiredPageEditor, ...props }: ComponentProps<typeof BoundPageEditor>) {
  // Called here, not inside the bound screen, because the screen has no seam for a page whose body
  // it cannot edit: it would show empty editors that discard what is typed into them.
  const controller = usePageEditorHook({ routeSlug: props.slug });
  const readOnly = pageBodyIsReadOnly({ page: controller.page });
  const shown = readOnly ? { ...controller, view: "preview" as const, setView: ignoreViewChange } : controller;
  return (
    <>
      {readOnly ? (
        <div className="notice warning page-body-read-only" role="status">{controller.t(PAGE_BODY_READ_ONLY_MESSAGE)}</div>
      ) : null}
      <BoundPageEditor {...props} usePageEditorHook={() => shown} />
    </>
  );
}
