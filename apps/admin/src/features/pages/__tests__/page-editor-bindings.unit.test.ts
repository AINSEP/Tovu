import { describe, expect, it, vi } from "vitest";
import { bindPageEditorHost } from "@jini-ai/admin/pages/page-editor-host";
import { bindPageEditorHostHooks } from "@jini-ai/admin/pages/hooks/page-editor-host.hooks";
import { THEME_DEFAULT_SENTINEL } from "@jini-ai/admin/pages/page-editor-rules";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { derivePostSlugBase, isAutomaticPostSlug } from "@jini-ai/cms/posts/slug";
import { DevicePreviewFrame } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreviewFrame";
import { DevicePreviewToggle } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreviewToggle";
import { DEVICE_PREVIEW_WIDTHS, useDevicePreviewDevice, usePreviewPaneWidth } from "@jini-ai/admin/shell/components/DevicePreview/DevicePreview.hooks";
import { ViewTemplateButton } from "@jini-ai/admin/shell/components/TemplateSource/ViewTemplateButton";
import { TermPicker } from "@jini-ai/admin/screens/taxonomy/TermPicker";
import { useTermListReveal } from "@jini-ai/admin/screens/taxonomy/hooks/use-term-list-reveal.hooks";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { useAgentScreenEntry } from "@jini-ai/admin/shell/hooks/use-agent-screen-context.hooks";
import { useExternalEntryRefresh } from "@jini-ai/admin/shell/hooks/use-external-entry-refresh.hooks";
import { isUnexpectedServerFailure } from "@jini-ai/admin/shell/lib/server-failure";
import { unchangedSaveHandlers } from "@jini-ai/admin/shell/lib/unchanged-save-warning";
import { slugRedirectPath } from "@jini-ai/admin/shell/lib/slug-redirect-path";
import { editorTemplateOptions } from "@jini-ai/admin/shell/lib/editor-template-options.rules";
import { useWiredTermPicker } from "../../taxonomy/taxonomy-wired.hooks";
import { PageEditor } from "../PageEditor";
import { useWiredPageEditor } from "../hooks/use-page-editor.hooks";
import { defaultPageEditorPort } from "../hooks/page-editor-dependencies.hooks";
import { defaultThemeCanvasPort } from "../hooks/theme-canvas-dependencies.hooks";
import { resolveCanvasTemplateChoice, useThemeCanvasStyling } from "../hooks/use-theme-canvas-styling.hooks";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useStandingDraftAutosave } from "@/hooks/use-standing-draft-autosave.hooks";
import { WiredThemePreviewReloadButton } from "../../themes/ThemePreviewReloadButton";
import { useThemePreviewFrame } from "../../themes/hooks/use-theme-preview-refresh.hooks";
import { pagePickerValue } from "../rules";

vi.mock("@jini-ai/admin/pages/page-editor-host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@jini-ai/admin/pages/page-editor-host")>();
  return { ...actual, bindPageEditorHost: vi.fn(actual.bindPageEditorHost) };
});
vi.mock("@jini-ai/admin/pages/hooks/page-editor-host.hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@jini-ai/admin/pages/hooks/page-editor-host.hooks")>();
  return { ...actual, bindPageEditorHostHooks: vi.fn(actual.bindPageEditorHostHooks) };
});

// Generic rule assembly and router adaptation moved to Jini with the factories. These checks
// keep the product's theme components, live API ports, locale and standing-draft hook in Tovu.
// Browser and taxonomy collaborators are selected here so the presets retain pages isolation.
describe("Page editor host bindings", () => {
  it("injects the Tovu editor hook and theme preview components", () => {
    expect(PageEditor).toBeTypeOf("function");
    expect(bindPageEditorHost).toHaveBeenCalledWith(expect.objectContaining({
      hooks: expect.objectContaining({ usePageEditorHook: useWiredPageEditor, useThemePreviewFrameHook: useThemePreviewFrame, useWiredTermPicker, useTermListReveal }),
      kit: expect.objectContaining({ WiredThemePreviewReloadButton, DevicePreviewFrame, DevicePreviewToggle, ViewTemplateButton, TermPicker }),
      deps: expect.objectContaining({ devicePreviewWidths: DEVICE_PREVIEW_WIDTHS, pagePickerValue, isDevMode: import.meta.env.DEV }),
    }));
  });

  it("keeps the theme picker bound to the shared theme-default sentinel", () => {
    expect(pagePickerValue({ templateChoice: null, availableTemplates: [] })).toBe(THEME_DEFAULT_SENTINEL);
  });

  it("binds the picker and canvas to the same Tovu shell order, with the legacy fallback", () => {
    const canvasShell = resolveCanvasTemplateChoice({ templateChoice: null, bodyFormat: "html" });
    expect(canvasShell).toBe("pages-default.html");
    expect(pagePickerValue({ templateChoice: null, availableTemplates: ["page-shell.html", "pages-default.html"] })).toBe(canvasShell);
    expect(pagePickerValue({ templateChoice: null, availableTemplates: ["page-shell.html"] })).toBe("page-shell.html");
  });

  it("injects Tovu API, locale, theme, draft and browser ports", () => {
    expect(bindPageEditorHostHooks).toHaveBeenCalledWith(expect.objectContaining({
      hooks: expect.objectContaining({ useLocaleHook: useAdminLocale, useStandingDraftAutosave, useThemeCanvasStyling,
        useDevicePreviewDevice, usePreviewPaneWidth, useAgentScreenEntry, useExternalEntryRefresh, useContentRefreshSubscription }),
      deps: expect.objectContaining({ isUnexpectedServerFailure, unchangedSaveHandlers, slugRedirectPath, editorTemplateOptions,
        port: defaultPageEditorPort, themeCanvasPort: defaultThemeCanvasPort, setTimeout, clearTimeout, document, window,
        derivePostSlugBase, isAutomaticPostSlug }),
      navigate,
    }));
  });
});
