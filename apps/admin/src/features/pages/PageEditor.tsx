import { htmlConsentWarning } from "@tovu/contracts/html-consent-warning";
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
import { PageBodyNotice } from "./PageBodyNotice";
import { PAGE_BODY_MESSAGES } from "./page-editor-i18n";
import {
  useOpenHtmlAfterConversion,
  usePageHtmlConversion,
  type PageHtmlConversion,
  type PageHtmlConversionApi,
} from "./hooks/use-page-html-conversion.hooks";
import { pageBodyIsReadOnly, pagePickerValue } from "./rules";
import { videoWatchLink } from "../../../plugin-adapters/video-embed";

const BoundPageEditor = bindPageEditorHost({
  hooks: {
    usePageEditorHook: useWiredPageEditor, useTabBarKeyboardHook: useTabBarKeyboard,
    useThemePreviewFrameHook: useThemePreviewFrame, usePreviewEmbedIds: useLivePreviewEmbedIds, useWiredTermPicker, useTermListReveal,
  },
  kit: { DevicePreviewFrame, DevicePreviewToggle, ViewTemplateButton, TermPicker, Icon, InteractiveHtmlEditor, WiredThemePreviewReloadButton, SuggestInput, TemplateSourceModal, PageExternalChangeBanner },
  deps: {
    devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, siteUrl, pagePublicPath, pagePickerValue, resolveTabBarTabIndex, standingDraftRecoveryMessage,
    pageExternalChangeBindings, pageEditorSurface, videoLink: videoWatchLink, isDevMode: import.meta.env.DEV,
  },
});

function ignoreViewChange() {}

function PageEditorScreen({ useOpenHtmlAfterConversionHook = useOpenHtmlAfterConversion, usePageEditorHook = useWiredPageEditor, conversion, ...props }: ComponentProps<typeof BoundPageEditor> & { conversion: PageHtmlConversion } & { useOpenHtmlAfterConversionHook?: typeof useOpenHtmlAfterConversion }) {
  // Called here, not inside the bound screen, because the screen has no seam for a page whose body
  // it cannot edit: it would show empty editors that discard what is typed into them.
  const controller = usePageEditorHook({ routeSlug: props.slug });
  useOpenHtmlAfterConversionHook({ controller, result: conversion.result });
  const readOnly = pageBodyIsReadOnly({ page: controller.page });
  const consentWarning = !readOnly && htmlConsentWarning({ html: controller.html });
  const shown = readOnly ? { ...controller, view: "preview" as const, setView: ignoreViewChange } : controller;
  // Only the Interactive canvas draws with the theme styles.
  const stylesFailed = shown.view === "interactive" && "failed" in controller.canvasStyling;
  return (
    <>
      <PageBodyNotice controller={controller} conversion={conversion} readOnly={readOnly} />
      {consentWarning ? <div className="notice warning" role="status">{controller.t(consentWarning)}</div> : null}
      {stylesFailed ? <div className="notice warning" role="status">{controller.t(PAGE_BODY_MESSAGES.stylesFailed)}</div> : null}
      <BoundPageEditor {...props} usePageEditorHook={() => shown} />
    </>
  );
}

export function PageEditor({ usePageHtmlConversionHook = usePageHtmlConversion, conversionApi, ...props }: ComponentProps<typeof BoundPageEditor> & { conversionApi?: PageHtmlConversionApi } & { usePageHtmlConversionHook?: typeof usePageHtmlConversion }) {
  const conversion = usePageHtmlConversionHook({ api: conversionApi });
  // A new key opens the editor again, which reads the stored page.
  return <PageEditorScreen key={conversion.generation} {...props} conversion={conversion} />;
}
