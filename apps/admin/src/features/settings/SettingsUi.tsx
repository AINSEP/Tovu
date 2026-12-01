import { bindSettingsUi, type SettingsUiProps } from "@jini-ai/admin/screens/settings/SettingsUi";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { createAdminByokKeyPanelTranslator } from "@jini-ai/admin/shell/components/AdminByokKeyPanel.hooks";
import { resolveAdminByokFooterStatusLine, useWiredAdminExecutionCredential } from "@/hooks/use-admin-execution-credential.hooks";
import { createSettingsTabChange } from "@jini-ai/admin/screens/settings/SettingsUi.hooks";
import { t as tApp } from "../../app-i18n";
import { tSettingsCapabilities as tCapability } from "../../lib/i18n-common";
import { useAdminThemeBoundary } from "../../admin-themes/use-admin-theme.hooks";
import { useTovuSettingsExecution } from "../../hooks/use-tovu-execution-adapters.hooks";
import { useTovuExecutionPolicy } from "../../hooks/use-tovu-execution-policy.hooks";
import { ExecutionTab, InstructionsTab, LanguageTab, MemorySettingsPanel, NotificationsTab, PrivacyTab, SETTINGS_DIALOG_DICTIONARIES } from "@jini-ai/ui";
import { I18nProvider, SettingsDialogShell } from "@jini-ai/admin/react/kit";
import "@jini-ai/ui/settings-dialog.css";
import { DEFAULT_PROVIDER_PRESETS } from "@jini-ai/integrations/media-providers/catalog";
import { ADMIN_LOCALES, DEFAULT_INSTRUCTIONS } from "../../lib/settings-tabs";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { Workspace } from "../workspace/Workspace";
import { t as tWorkspace } from "../workspace/workspace-i18n";
import { DEFAULT_EXECUTION_CONFIG } from "../../lib/execution-settings";
import { useWiredSettingsLocaleSync } from "../../integrations/jini-admin/settings-locale-sync.hooks";
import { useSettingsUi } from "./hooks/use-settings-ui.hooks";
import { useSettingsActiveTabScroll } from "@jini-ai/admin/screens/settings/hooks/use-settings-active-tab-scroll.hooks";
import { AdminByokKeyFooter, AdminByokMigrationPrompt, AdminByokSettingsFooter } from "@jini-ai/integrations/react/admin-credentials/AdminByokKeyPanel";
import { TOVU_ADMIN_VERSION } from "../../lib/app-version";
import { createProbeErrorDescriber } from "../../lib/shell-collaborators";
import { SETTINGS_EXECUTION_PRODUCT_VARS } from "../../integrations/jini-admin/settings-execution-copy";
import { useAiAgentPresentation } from "@jini-ai/chat/react/admin-execution/hooks/use-ai-agent-presentation.hooks";
import { isDesktopAdmin, scopeKeys } from "./ai-agent-presentation";
import "@jini-ai/admin/screens/settings/user-interface-settings.css";
import { useUserInterfaceTab } from "./hooks/use-user-interface-tab.hooks";
import { useAdminBrowserAgentSettings, webMcpT } from "../webmcp/browser-agent-settings.hooks";
import { BrowserAgentSettingsPanel } from "@jini-ai/admin/screens/webmcp/BrowserAgentSettingsPanel";

/** Host bindings for Jini's Settings shell and tabs (`@jini-ai/admin/screens/settings/SettingsUi`
 * and `SettingsUiTabs`). The host keeps independent ledger slices, credential-aware execution,
 * the version-only About body, and Workspace's own controller. The inline shell mounts once;
 * legacy Skills/Appearance links and the local-CLI option remain wired through the shared tabs. */

export const hooks: SettingsUiProps["hooks"] = {
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useSettingsUiHook: useSettingsUi,
  useSettingsActiveTabScrollHook: useSettingsActiveTabScroll,
  useSettingsLocaleSyncHook: useWiredSettingsLocaleSync,
  useSettingsExecutionHook: useTovuSettingsExecution,
  useExecutionPolicy: useTovuExecutionPolicy,
  useAiAgentPresentationHook: useAiAgentPresentation,
  useAdminExecutionCredentialHook: useWiredAdminExecutionCredential,
  useAdminLocale, useUserInterfaceTab, useAdminBrowserAgentSettings,
};

const aboutVersion = `Tovu Admin ${TOVU_ADMIN_VERSION}`;

export const kit: SettingsUiProps["kit"] = {
  BrowserAgentSettingsPanel,
  I18nProvider,
  SettingsDialogShell: ({ activeTabId, ...props }) => <SettingsDialogShell {...props} {...(activeTabId === undefined ? {} : { activeTabId })} />,
  ExecutionTab: ({ localCliUnavailableReason, apiKeyPlaceholder, ...props }) => <ExecutionTab {...props}
    {...(localCliUnavailableReason === undefined ? {} : { localCliUnavailableReason })}
    {...(apiKeyPlaceholder === undefined ? {} : { apiKeyPlaceholder })} />,
  InstructionsTab, NotificationsTab, PrivacyTab, LanguageTab, MemorySettingsPanel, Workspace,
/**
 * About tab body: version only, no updater surface.
 *
 * Deliberately NOT `@jini-ai/ui`'s own `AboutTab`, even though the dispatch
 * table names it as the drop-in to use. Reason, found while wiring it up:
 * `AboutTab`'s update-status row always renders `t(control.statusKey)`,
 * and every branch of `deriveAboutUpdateControl` (ui-core) sets `statusKey`
 * to a semantic dictionary id like `settings.updateStatusUnsupported` — never
 * to literal English, unlike this file's own tab labels. There is no
 * `UpdaterModel` state that produces a null status text, and
 * `showReleaseLink` is `true` in every reachable static state, so "omit the
 * updater surface entirely" (the dispatch's own instruction) cannot be done
 * through `AboutTab`'s props at all. Composing a minimal panel instead is
 * the smallest change that actually satisfies "version info only, no
 * updater" rather than papering over the raw-key display. Worth fixing
 * upstream: `ABOUT_UPDATE_KEYS` has no literal-English fallback path the way
 * every other tab's default labels do.
 *
 * Takes `t` as a prop rather than calling `useT()` itself: this module-scope
 * function isn't a descendant of the `I18nProvider` mounted in `SettingsUi`'s
 * own return value below (a component is never inside the context tree it
 * renders), so a `useT()` call here would silently resolve to context.tsx's
 * passthrough default instead of the real dictionary. See the `const t = ...`
 * comment inside `SettingsUi` for the full explanation.
 *
 * @complexity O(1) — fixed-shape render, no iteration, no branching.
 * @overallScore 100 — no branches, no I/O, no state.
 */
  AboutPanel: ({ t, tCap }) => (
    <section className="jini-settings-section">
      <div className="jini-settings-section-card">
        <div className="jini-field">
          <span className="jini-field-label">{t("Version")}</span>
          <strong>{aboutVersion}</strong>
        </div>
        <p className="jini-hint">
          {tCap({ key: "Tovu is a server CMS — new versions ship with a deployment, not an in-app updater." })}
        </p>
      </div>
    </section>
  ),
  AdminByokMigrationPrompt, AdminByokKeyFooter, AdminByokSettingsFooter,
};

export const deps: SettingsUiProps["deps"] = {
  createAdminByokKeyPanelTranslator,
  SETTINGS_DIALOG_DICTIONARIES, ADMIN_LOCALES, DEFAULT_INSTRUCTIONS, DEFAULT_EXECUTION_CONFIG,
  tApp, tCapability, tWorkspace, navigate, createSettingsTabChange, DEFAULT_PROVIDER_PRESETS,
  isDesktopAdmin, defaultLocalAgentId: "claude", scopeKeys,
  SETTINGS_EXECUTION_PRODUCT_VARS, createProbeErrorDescriber, resolveAdminByokFooterStatusLine,
  webMcpT,
  memoryUnavailableNote: "Tovu's assistant doesn't persist extracted facts across conversations yet — that's separate from chat history, which does persist. The control below is shown for reference and disabled until it does.",
  localCliDataAttribute: "data-tovu-local-cli",
  legacySkillsPath: "/addons/skills",
  legacyAppearancePath: "/admin-ui?tab=appearance",
  now: () => Date.now(),
};

export const SettingsUi = bindSettingsUi({ hooks, kit, deps });
