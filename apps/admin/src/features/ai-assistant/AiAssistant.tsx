import { resolveByokConfig } from "@jini-ai/admin/screens/settings/rules";
import { createAdminByokKeyPanelTranslator } from "@jini-ai/admin/shell/components/AdminByokKeyPanel.hooks";
import { resolveAdminByokFooterStatusLine } from "@/hooks/use-admin-execution-credential.hooks";
import { createAiAssistantTranslator, useHostAssistantRestartAllowed } from "./AiAssistant.hooks";
import type { useAdminThemeBoundary } from "../../admin-themes/use-admin-theme.hooks";
import { useId } from "react";
import { useAdminLocale } from '../../hooks/use-admin-locale.hooks';
import type { useTovuSettingsExecution } from '../../hooks/use-tovu-execution-adapters.hooks';
import type { useTovuExecutionPolicy } from '../../hooks/use-tovu-execution-policy.hooks';
import { isDesktopAdmin, scopeKeys } from '../settings/ai-agent-presentation';
import { localCliScopeCopy } from '@jini-ai/chat/react/admin-execution/ai-agent-presentation';
import { hostLocalCliScopeLabel } from '../../integrations/jini-admin/settings-execution-copy';
import {
  ByokProviderForm,
  ExecutionTab,
  SETTINGS_DIALOG_DICTIONARIES,
} from "@jini-ai/ui";
import { I18nProvider, SettingsDialogShell, type SettingsDialogTab } from "@jini-ai/admin/react/kit";
import "@jini-ai/ui/settings-dialog.css";
import { DEFAULT_PROVIDER_PRESETS } from "@jini-ai/integrations/media-providers/catalog";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { AdminByokKeyFooter, AdminByokMigrationPrompt, AdminByokSettingsFooter, resolveByokSettingsStatusLine } from "@jini-ai/integrations/react/admin-credentials/AdminByokKeyPanel";
import { AdminAssistantSwitch } from "@jini-ai/admin/screens/assistant-settings/AdminAssistantSwitch";
import { useAdminAssistantSwitch } from "@jini-ai/admin/screens/assistant-settings/use-admin-assistant-switch.hooks";
import { AssistantDaemonRestart } from "@jini-ai/admin/screens/assistant-settings/AssistantDaemonRestart";
import { AdminPermanentDeletes } from "@jini-ai/admin/screens/assistant-settings/AdminPermanentDeletes";
import { AdminSubagents } from "@jini-ai/admin/screens/assistant-settings/AdminSubagents";
import { AssistantToggleRow } from "@jini-ai/admin/screens/assistant-settings/AssistantToggleRow";
import { VisitorAssistantPanel } from "@jini-ai/admin/screens/assistant-settings/VisitorAssistantPanel";
import { useVisitorAssistantPanel } from "@jini-ai/admin/screens/assistant-settings/use-visitor-assistant-panel.hooks";
import type { VisitorCredentialFormController } from "@jini-ai/admin/screens/assistant-settings/visitor-credential-form-port";
import { VisitorAssistantTabs } from "@jini-ai/admin/screens/assistant-settings/VisitorAssistantTabs";
import { VisitorToolsPanel } from "@jini-ai/admin/screens/assistant-settings/VisitorToolsPanel";
import { visitorAssistantTabsBindings, visitorToolsPanelBindings } from "./hooks/visitor-tools-dependencies.hooks";
import { adminPermanentDeletesBindings, adminSubagentsBindings } from "./owner-grant-bindings";
// The visitor tabs' segmented pill look (`.jini-chat-settings-segmented`) lives with the chat dock's styles.
import "../../styles/assistant.css";
import {
  visitorCredentialSaveIdleMessage,
  visitorCredentialSaveStatusMessage,
  visitorKeyFooterLines,
} from "./rules";
import "./ai-assistant.css";
import type { useAdminExecutionMode } from "./hooks/use-admin-execution-mode.hooks";
import { useWiredAssistantDaemonRestart } from "./hooks/assistant-daemon-restart-dependencies.hooks";
import type { useWiredAdminExecutionCredential } from "../../hooks/use-admin-execution-credential.hooks";
import { DEFAULT_EXECUTION_CONFIG } from "../../lib/execution-settings";
import { createProbeErrorDescriber } from "../../lib/shell-collaborators";
import {
  type useAiAssistantTab,
  resolveAiAssistantTabSubtitle,
  type useWiredAiAssistant,
} from "./hooks/use-ai-assistant.hooks";
import { useWiredVisitorCredentialForm } from "./hooks/visitor-credential-form-dependencies.hooks";
import { useStoredCredentialHint } from "@jini-ai/admin/shell/hooks/use-credential-hint.hooks";
import { storedCredentialHint } from "@/lib/credential-copy";
import type { useWiredAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { translateAdminNavLabel } from "../../lib/admin-nav-i18n";
import type { useWiredSettingsLocaleSync } from "@/integrations/jini-admin/settings-locale-sync.hooks";

import { type Translate } from '@jini-ai/core/text';
/** AI Assistant route: visitor enablement, credentials and tools; admin execution and grants;
 * and the roadmap disclosure. Controllers and ports own state and server operations. */

/** One not-yet-built control. `detail` is the operator-facing "what would this do for me", not an
 * implementation note — the point of surfacing these is that the gaps are decision-relevant. */
interface RoadmapItem {
  key: string;
  label: string;
  detail: string;
}

/**
 * The controls this screen deliberately does not have yet.
 *
 * Two distinct concerns, kept distinct rather than collapsed into one "limits" row, because they
 * fail differently: a cost cap bounds the bill, and a status view is how you notice a problem is
 * happening. Shipping only one of them would leave a real hole that a combined label would hide.
 *
 * Per-visitor rate limiting used to be listed here and **shipped** in SPEC-046 REQ-7 — the public
 * chat endpoint is now bounded at 10 requests / 5 min / IP (`SITE_ASSISTANT_PER_IP` in
 * `apps/website/src/contracts/core/rate-limit/rate-limit.ts`). It is deliberately not surfaced as a *control* yet: the window
 * is a code constant, not an operator-editable setting, so a row here would imply a knob that does
 * not exist. Move it into the settings surface above, not back into this list, if it becomes tunable.
 */
const ROADMAP: readonly RoadmapItem[] = [
  {
    key: "budget",
    label: "Token / cost budget caps",
    detail:
      "Per-day and per-conversation spend ceilings, with the assistant disabling itself when a ceiling is exhausted. Until this exists, the switch above is the only spending control.",
  },
  {
    key: "status",
    label: "Live status and recent activity",
    detail:
      "Assistant health, recent conversation counts, and spend to date — the view that would tell you a budget or rate-limit problem is happening while it is happening.",
  },
];

/** Shared 16px icon frame, so a tab's glyph can be written as bare path data. Same helper, same
 *  reason, as `features/settings/SettingsUi.tsx`'s — kept local rather than exported from there because that
 *  file is a screen, not a component library, and importing a screen for one SVG wrapper would couple
 *  two unrelated sections. If a third screen needs it, that is the point to promote it. */
function TabIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
      {children}
    </svg>
  );
}

// `t` is required: the only caller (`AiAssistant`) always threads its own, so a default never applied.
function RoadmapChecklist({ t }: { t: (key: string) => string }) {
  return (
    <section className="assistant-roadmap">
      <h2>{t("Not built yet")}</h2>
      <p className="muted-cell">
        {t(
          "These operator controls are planned but not implemented. Nothing below is active — turning the assistant on today means running it without a cost ceiling, without per-visitor rate limiting, and without a live activity view.",
        )}
      </p>
      {ROADMAP.map((item) => (
        <details key={item.key}>
          <summary>
            {/* Disabled and unchecked: this is a status marker, not a control. A live-looking
                checkbox here would imply the feature can be enabled from this screen. */}
            <input type="checkbox" checked={false} disabled readOnly aria-hidden="true" tabIndex={-1} />
            <span>{t(item.label)}</span>
            <span className="assistant-roadmap-tag">{t("Not implemented")}</span>
          </summary>
          <p className="muted-cell">{t(item.detail)}</p>
        </details>
      ))}
    </section>
  );
}

/**
 * Execution mode for the ADMIN's own assistant — the Local CLI / BYOK segmented control and the
 * detected-CLI grid, mounted here directly under {@link AdminAssistantSwitch}.
 *
 * ## Copied, not moved
 *
 * `features/settings/SettingsUi.tsx`'s "Execution mode" tab still exists and still renders the same
 * `ExecutionTab` against the same ledger namespace. This is a second mount of one component over one
 * store, not a fork and not a relocation: both screens read and write `core.execution`, so a change
 * made here is visible there and vice versa. That is the intended behaviour — the setting has one
 * home in the ledger and two places an operator might look for it — but it does mean the two mounts
 * cannot be allowed to drift in their props. If one gains a prop that changes what gets stored, the
 * other needs it too.
 *
 * ## Why this belongs on the Admin tab
 *
 * This is the tab about the assistant in THIS admin, and execution mode is the single setting that
 * decides what actually answers it: a CLI detected on the Tovu server, or a BYOK key held in this
 * browser. The switch above only shows and hides the panel. Everything that determines whether the
 * panel can do anything is here.
 *
 * ## The port, and the one thing it must not do
 *
 * `createExecutionPort({ useAdminStoredCredential: true })` — the same call `SettingsUi.tsx` makes.
 * The `useStoredCredential: true` opt-in that {@link VisitorCredentialForm} passes must never appear
 * here: that flag makes the probe routes fall back to the SITE's server-side visitor credential, and
 * this screen is about the admin's own key. Opting in would silently test a different key than the
 * one this tab configures.
 *
 * `useAdminStoredCredential` is the correct flag for that same key, which is server-side and
 * write-only since 2026-08-05 — so the field this screen renders is legitimately empty and the
 * probes had nothing to send. It is what makes the Model field a live picker here instead of the
 * free-text box it fell back to. See `lib/execution-settings.ts`'s comments on both options for the
 * full reasoning. State lives in `hooks/use-admin-execution-mode.hooks.ts`.
 */
interface AdminExecutionModeProps {
  useAdminLocaleHook: typeof useAdminLocale;
  useTovuSettingsExecutionHook: typeof useTovuSettingsExecution;
  useExecutionPolicy: typeof useTovuExecutionPolicy;
  useAdminExecutionModeHook: typeof useAdminExecutionMode;
  /**
   * Dependency injection seam for tests — same convention as `useAdminExecutionModeHook` above, and
   * the same seam `SettingsUi.tsx`'s own `useAdminExecutionCredentialHook` prop opens over the SAME
   * shared hook. Was an inline `useWiredAdminExecutionCredential({...})` call in the body until this
   * pass; the two mounts must stay consistent (see this component's own "must never disagree" doc
   * above), so both convert together rather than one seaming ahead of the other.
   */
  useAdminExecutionCredentialHook: typeof useWiredAdminExecutionCredential;
  /** `AiAssistant`'s own `t` — see {@link AdminAssistantSwitchProps.t}'s doc (`@jini-ai/admin`). */
  t?: (key: string) => string;
}

/**
 * Resolves `t` to the English-passthrough default when a caller passes none — same
 * `??`-avoidance idiom `MenuEditor.tsx`'s `orEmpty`/`AssistantDock.tsx`'s/`App.tsx`'s resolver
 * groups use (2026-08-14, DI migration sweep's complexity follow-up): ESLint's
 * cyclomatic-complexity rule counts a default parameter value inside a function's OWN body as one
 * of that function's own branches — a call out to a separately-scoped resolver does not. Shared by
 * `AdminExecutionMode` and `VisitorCredentialKeyFooter` below, since both use the identical
 * `(key: string) => key` fallback.
 */
function resolveT({ override }: { override: ((key: string) => string) | undefined }, _options: Record<string, never> = {}): (key: string) => string {
  return override ?? ((key: string) => key);
}
/** Exported (unlike `AdminAssistantSwitch`) so `AdminExecutionMode.unit.test.tsx` can drive its two
 *  DI seams directly, the same way `VisitorCredentialForm` is exported for its own test file. */
export function AdminExecutionMode(props: AdminExecutionModeProps) {
  // No `AdminExecutionModeProps = {}` default on the parameter itself (2026-08-14, same reasoning
  // as `App.tsx`'s own removal): every real call site is JSX, which always constructs an actual
  // props object — `{}` when no attributes are given, never `undefined` — and every field on
  // `AdminExecutionModeProps` is optional, so `{}` still satisfies the type.
  const useAdminExecutionModeHook = props.useAdminExecutionModeHook;
  const useAdminExecutionCredentialHook = props.useAdminExecutionCredentialHook;
  const t = resolveT({ override: props.t });
  const { port, execution } = useAdminExecutionModeHook();
  const locale = props.useAdminLocaleHook();
  const executionPolicy = props.useTovuSettingsExecutionHook({ config: execution.value, onChange: execution.onChange, locale }, { usePolicy: props.useExecutionPolicy });

  // Called unconditionally, ahead of the `execution.value === null` gate below (rules of hooks) —
  // same reasoning `SettingsUi.tsx`'s identical call documents: the credential hook's own effects
  // don't read `byok` until an explicit Save/migrate press, and the panel this feeds isn't rendered
  // until past the gate anyway.
  const adminCredential = useAdminExecutionCredentialHook({
    byok: resolveByokConfig({ executionConfig: execution.value, defaultByok: DEFAULT_EXECUTION_CONFIG.byok }),
    onByokChange: (byok) => execution.onChange({ ...(execution.value ?? DEFAULT_EXECUTION_CONFIG), byok }),
  });

  // `null` until the initial ledger read settles. Rendering `ExecutionTab` against the default config
  // in the meantime would show "Local CLI" selected for a workspace that has BYOK stored, and the
  // first edit would then diff against a base that was never what was persisted.
  if (execution.value === null) return <p className="muted-cell">{t("Loading execution settings…")}</p>;

  return (
    <section className="assistant-execution" data-tovu-local-cli={executionPolicy.visibility}>
      {execution.loadError ? <div className="save-error">{execution.loadError}</div> : null}
      <AdminByokMigrationPrompt useAdminLocaleHook={useAdminLocale} createTranslator={createAdminByokKeyPanelTranslator} controller={adminCredential} agentHandle="ai-assistant-admin-byok-migration" />
      {executionPolicy.note && <p className="muted-cell" role="status">{executionPolicy.note}</p>}
      <ExecutionTab
        presets={DEFAULT_PROVIDER_PRESETS}
        config={executionPolicy.config}
        onConfigChange={executionPolicy.onConfigChange}
        localCliUnavailableReason={executionPolicy.unavailableReason}
        port={port.current}
        // Detection runs wherever the Tovu SERVER runs. On desktop that is this computer;
        // on a deployed CMS it is a different one. Share Settings' bridge-based scope copy
        // so neither mount makes a false claim about whose CLIs these are.
        localCliScopeLabel={hostLocalCliScopeLabel({ locale, key: localCliScopeCopy({ desktop: isDesktopAdmin({}), ...scopeKeys }) })}
        // The admin's own BYOK credential is encrypted server-side and write-only (2026-08-05) —
        // same six pass-through props `SettingsUi.tsx`'s mount sets, and for the same "must never
        // disagree" reason this file's own header already documents for `useStoredCredential`. The
        // two footers write DISJOINT patches (key vs. settings); see
        // `hooks/use-admin-execution-credential.hooks.ts`. `canDiscoverModels` keeps a provider switch
        // from probing with a key saved for another endpoint; `describeProbeError` words the server's
        // endpoint-pin refusals in plain language (`@jini-ai/admin/shell/lib/stored-credential-endpoint`).
        apiKeyStoredExternally={adminCredential.apiKeyStoredExternally}
        apiKeyPlaceholder={adminCredential.apiKeyPlaceholder}
        canDiscoverModels={adminCredential.canDiscoverModels}
        describeProbeError={createProbeErrorDescriber({ t })}
        apiKeyFooter={<AdminByokKeyFooter useAdminLocaleHook={useAdminLocale} createTranslator={createAdminByokKeyPanelTranslator} resolveByokFooterStatusLine={resolveAdminByokFooterStatusLine} controller={adminCredential} agentHandle="ai-assistant-admin-byok-save-key" t={t} />}
        formFooter={<AdminByokSettingsFooter useAdminLocaleHook={useAdminLocale} createTranslator={createAdminByokKeyPanelTranslator} controller={adminCredential} agentHandle="ai-assistant-admin-byok-save-settings" t={t} />}
      />
      {/*
        Save feedback for the ledger's OWN debounced auto-save — `SettingsUi.tsx` gets the equivalent
        from its page chrome (`mergeSaveStates` across six slices); this screen has no such chrome, so
        without a line here Local CLI edits (mode switch, agent pick, env change — none of which have
        an explicit save button) would be completely silent. Local CLI mode ONLY: every BYOK field
        edit routes through this SAME `execution.onChange` (see `ByokProviderForm`'s `onConfigChange`),
        so while BYOK is selected this line used to fire in parallel with whichever of the two footers
        above just confirmed its own save — two stacked "Saved." lines under one button press (owner-
        reported). BYOK mode's two explicit buttons already own all user-facing save confirmation for
        their fields, so this generic line has nothing left to say there.
      */}
      {executionPolicy.config.mode === "local-cli" ? (
        <>
          <p className="assistant-save-line" role="status">
            {execution.saveState.status === "saving" ? t("Saving…") : null}
            {execution.saveState.status === "saved" ? t("Saved.") : null}
          </p>
          {execution.saveState.status === "error" ? <div className="save-error">{execution.saveState.message}</div> : null}
        </>
      ) : null}
    </section>
  );
}

/** Visitor credentials are separate from the admin's own encrypted, server-side credential.
 * The site credential serves public conversations and requires TOVU_SITE_KEY for encryption;
 * a missing key fails closed. Explicit Save key and Save model settings write separate patches.
 * Mounting or hydrating the form never writes a credential. */
/** The "test it, see what it allows, know it saved" trio directly under the key field — the Save
 *  button, the Test Key button, and the discovery/save status lines. Split out of
 *  `VisitorCredentialForm` per the complexity-pass extraction rule: this block alone accounted for
 *  nearly all of the parent's branches (the Save/Test-Key `disabled` conditions, the three
 *  discovery-status lines, the five save-state lines), so pulling it into its own top-level
 *  component — mirroring `AdminExecutionMode`'s own `AdminByokKeyFooter` split immediately above in
 *  this same file — is what actually moved the parent's score, not just its ESLint per-closure one. */
type VisitorCredentialKeyFooterProps = Pick<
  VisitorCredentialFormController,
  "saveState" | "stored" | "storedKeyIsForOtherEndpoint" | "discovery"
> & {
  /** `AiAssistant`'s own `t` — see {@link AdminAssistantSwitchProps.t}'s doc (`@jini-ai/admin`). Defaults to English
   *  passthrough so `VisitorCredentialForm.unit.test.tsx`'s direct renders (no `t` passed) keep
   *  finding "Save key"/"Test Key" by their exact English accessible names. */
  t?: (key: string) => string;
};

/** The "Save model settings" control and its status line, directly under Model — the
 *  sibling of {@link VisitorCredentialKeyFooter}, and separate from it for the same reason the admin
 *  panel's two footers are separate: two buttons writing two disjoint patches belong beside the
 *  fields each one writes, and neither may report the other's work. */
type VisitorCredentialSettingsFooterProps = Pick<
  VisitorCredentialFormController,
  "dirty" | "settingsSaveState" | "saveSettings"
> & {
  /** `AiAssistant`'s own `t` — see {@link AdminAssistantSwitchProps.t}'s doc (`@jini-ai/admin`). */
  t?: (key: string) => string;
};

/** The status span next to the Save/Test Key buttons — one of three mutually exclusive messages
 *  keyed on `discovery.status`. Pulled to a top-level pure function, same reasoning as
 *  `storedCredentialHint`: it was three sibling ternaries in the footer's JSX,
 *  now one independently testable decision. */
/**
 * @param t - `AiAssistant`'s own `t` — see {@link AdminAssistantSwitchProps.t}'s doc (`@jini-ai/admin`). Defaults to
 *   English passthrough so `VisitorCredentialForm.unit.test.tsx`'s direct, locale-unaware calls
 *   keep asserting the exact English strings they always have.
 */
/** {@link visitorCredentialKeyStatusMessage}'s idle line on its own: always a string, so the Test key
 *  ⓘ reads it without a null fallback that could never apply. */
function visitorCredentialKeyIdleMessage(t: Translate): string {
  return t("Checks the key against the provider and lists the models it can use.");
}

export function visitorCredentialKeyStatusMessage(
  discovery: VisitorCredentialFormController["discovery"],
  { t = (key) => key }: { t?: Translate } = {},
): string | null {
  if (discovery.status === "ok") {
    return t("Key works — {count} models available.").replace("{count}", String(discovery.models.length));
  }
  if (discovery.status === "idle") return visitorCredentialKeyIdleMessage(t);
  if (discovery.status === "loading") return t("Asking the provider which models this key allows…");
  return null;
}

/** The Save key / Test Key pair, on the key input's own line (`ByokProviderForm`'s `apiKeyActions`,
 *  2026-10-09 redesign). Split from {@link VisitorCredentialKeyFooter}, which keeps the status lines
 *  under the field: buttons beside the input they act on, results on their own full-width lines. */
type VisitorCredentialKeyActionsProps = Pick<
  VisitorCredentialFormController,
  "config" | "saveState" | "hasUsableKey" | "discovery" | "saveKey" | "runKeyTest" | "stored" | "storedKeyIsForOtherEndpoint"
> & { t?: (key: string) => string };

export function VisitorCredentialKeyActions({
  config,
  saveState,
  hasUsableKey,
  discovery,
  saveKey,
  runKeyTest,
  stored,
  storedKeyIsForOtherEndpoint,
  t: tProp,
}: VisitorCredentialKeyActionsProps) {
  const t = resolveT({ override: tProp });
  // The two IDLE status lines are instructions, so each rides in an ⓘ beside the button it explains
  // (owner, 2026-10-09); results still print under the field (`VisitorCredentialKeyFooter`).
  const testInfo = visitorCredentialKeyIdleMessage(t);
  const saveInfo = visitorCredentialSaveIdleMessage({ stored, t, storedKeyIsForOtherEndpoint });
  return (
    <>
      {/* An explicit "Test Key" control, in addition to the debounced automatic discovery. Two
          reasons, and the second is the important one:

          1. The automatic path only fires against a PRESET-supplied endpoint (see the security
             gate in `rules.ts`). For a custom or hand-typed base URL, this button is the only way
             to discover models — and being an explicit, deliberate press is exactly what makes
             sending the credential to an operator-chosen host acceptable there.
          2. Even on a preset endpoint, "type a key and wait for a list to appear" is a weak
             affordance: nothing tells the operator whether the key was accepted, rejected, or
             simply not looked at yet. A button that reports a count answers the question they
             actually have, which is "is this key any good?" */}
      <button
        type="button"
        className="jini-btn jini-byok-test-btn"
        onClick={() => void runKeyTest()}
        // `hasUsableKey`, not `config.apiKey.trim()`. A stored key is a perfectly testable
        // key — the server has it even though this field is empty — and disabling the
        // control told the operator their working credential could not be checked.
        disabled={!hasUsableKey || discovery.status === "loading"}
        {...agentHandle({ handle: "ai-assistant-visitor-test-key" }, { role: "button", label: "Test the visitor-facing API key against the provider" })}
      >
        {discovery.status === "loading" ? t("Testing…") : t("Test key")}
      </button>
      <InfoTip label={testInfo} triggerLabel={t("More info: {name}").replace("{name}", () => t("Test key"))} agentHandle="ai-assistant-visitor-test-key-info" />
      {/* The ONLY control that writes the KEY on this screen (its sibling
          `VisitorCredentialSettingsFooter` writes the other fields, and never a key).

          Disabled whenever the field is blank, stored key or not: this button's only job is to
          write the key, and an empty field has no key to write. A stored key does NOT re-enable
          it — the same narrowing the admin panel's Save key already carries. */}
      <button
        type="button"
        className="btn-primary"
        onClick={() => void saveKey()}
        disabled={!config.apiKey.trim() || saveState.status === "saving"}
        {...agentHandle({ handle: "ai-assistant-visitor-save-key" }, { role: "button", label: "Save the visitor-facing API key" })}
      >
        {saveState.status === "saving" ? t("Saving…") : t("Save key")}
      </button>
      <InfoTip label={saveInfo} triggerLabel={t("More info: {name}").replace("{name}", () => t("Save key"))} agentHandle="ai-assistant-visitor-save-key-info" />
    </>
  );
}

/** Status lines under the key field: what Test Key found, and whether the key saved. */
export function VisitorCredentialKeyFooter({
  saveState,
  stored,
  storedKeyIsForOtherEndpoint,
  discovery,
  t: tProp,
}: VisitorCredentialKeyFooterProps) {
  // `t`'s default is resolved through `resolveT` (see that function's own doc, next to
  // `AdminExecutionMode` above) rather than inline here — keeps this function's cyclomatic
  // complexity under the ceiling.
  const t = resolveT({ override: tProp });
  const lines = visitorKeyFooterLines({ discoveryStatus: discovery.status, saveStatus: saveState.status, storedKeyIsForOtherEndpoint });
  const keyStatus = lines.keyStatus ? visitorCredentialKeyStatusMessage(discovery, { t }) : null;
  return (
    <div className="assistant-key-footer">
      {keyStatus ? <p className="assistant-key-status" role="status">{keyStatus}</p> : null}

      {/* `t` passes a provider's own error text through unchanged; it translates only this screen's
          own plain-language probe copy (`@jini-ai/admin/shell/lib/stored-credential-endpoint`'s `describeProbeError`). */}
      {discovery.status === "error" ? <div className="save-error">{t(discovery.message)}</div> : null}

      {/*
        No model picker here, deliberately: `ByokProviderForm`'s own Model field renders a real
        searchable picker whenever live discovery returns models, so there is one model control
        (a second "Model for visitors" select here once edited the same value four fields apart).
      */}

      {/* Save key's status line — see `visitorCredentialSaveStatusMessage`'s own doc comment for
          the mask/placeholder reasoning, and for why `dirty` is no longer read here. */}
      {lines.saveLine ? <p className="assistant-save-line">{visitorCredentialSaveStatusMessage({ saveState, stored }, { t, storedKeyIsForOtherEndpoint })}</p> : null}
      {saveState.status === "error" ? <div className="save-error">{t(saveState.message)}</div> : null}
    </div>
  );
}

/**
 * The "Save model settings" control and status line, in `ByokProviderForm`'s `modelFooter` slot.
 * It saves Model plus the Base URL and Max tokens inside Advanced; it never writes the key.
 *
 * Gated on `dirty` exactly as the old single Save was: this is the button that could otherwise
 * offer, on load, to write back the values the server just sent — or, if hydration had failed, this
 * form's hardcoded defaults over a perfectly good stored credential. See the controller's `dirty`
 * doc. It is NOT gated on the key field, because settings are not the key.
 *
 * @complexity Time/space: O(1).
 */
export function VisitorCredentialSettingsFooter({
  dirty,
  settingsSaveState,
  saveSettings,
  t: tProp,
}: VisitorCredentialSettingsFooterProps) {
  const t = resolveT({ override: tProp });
  const statusLine = resolveByokSettingsStatusLine({ status: settingsSaveState.status }, { t });

  return (
    <div className="assistant-settings-footer">
      <div className="assistant-key-actions">
        {/* `.btn-primary`, the same burnt-orange as Save key — see `AdminByokKeyPanel.tsx`'s
            identical button for the reasoning. The two panels must not disagree about this. */}
        <button
          type="button"
          className="btn-primary"
          onClick={() => void saveSettings()}
          disabled={!dirty || settingsSaveState.status === "saving"}
          {...agentHandle({ handle: "ai-assistant-visitor-save-settings" }, { role: "button", label: "Save the visitor assistant's provider/model settings" })}
        >
          {settingsSaveState.status === "saving" ? t("Saving…") : t("Save model settings")}
        </button>
      </div>
      {statusLine ? <p className="assistant-save-line">{statusLine}</p> : null}
      {settingsSaveState.status === "error" ? <div className="save-error">{t(settingsSaveState.message)}</div> : null}
    </div>
  );
}


interface VisitorCredentialFormProps {
  useStoredCredentialHintHook: typeof useStoredCredentialHint;
  useAdminLocaleHook: typeof useAdminLocale;
  useVisitorCredentialFormHook: typeof useWiredVisitorCredentialForm;
  /** `AiAssistant`'s own `t` — see {@link AdminAssistantSwitchProps.t}'s doc (`@jini-ai/admin`). Defaults to English
   *  passthrough so `VisitorCredentialForm.unit.test.tsx`'s direct render (no `t` passed) keeps
   *  finding "Provider"/the intro copy by their exact English text. */
  t?: (key: string) => string;
}

export function VisitorCredentialForm({
  useVisitorCredentialFormHook,
  useStoredCredentialHintHook,
  useAdminLocaleHook,
  t = (key: string) => key,
}: VisitorCredentialFormProps) {
  const {
    loadState,
    config,
    editConfig,
    preset,
    discovery,
    connectionTest,
    stored,
    saveState,
    settingsSaveState,
    dirty,
    hasUsableKey,
    storedKeyIsForOtherEndpoint,
    providerGroups,
    selectPresetById,
    saveKey,
    saveSettings,
    runKeyTest,
    runTestConnection,
  } = useVisitorCredentialFormHook();

  /**
   * The provider picker — ONE native `<select>` labelled "Provider", with "Protocols" and
   * "Gateways" optgroups (owner, 2026-10-09). It replaced a chip row: six chips spread across the
   * page for a choice made once. A native select is keyboard- and screen-reader-complete for free.
   *
   * Picking an option runs the same `selectPreset` the chips ran (via the hook's
   * `selectPresetById`), so autosave and field population are identical. See
   * `@jini-ai/admin/screens/assistant-settings/use-visitor-credential-form.hooks`'s `selectPreset` for the
   * non-obvious snapshotting behaviour behind switching providers, and that package's
   * `visitor-credential-form.rules`'s `configuredPresetIds` for what an
   * option's "(configured)" suffix — the chips' filled dot — actually claims. The default (saved
   * provider, else Anthropic) is decided in the hook and `rules.ts`, not here.
   */
  const providerSelectId = useId();
  const apiKeyPlaceholder = useStoredCredentialHintHook({ stored, storedKeyIsForOtherEndpoint, storedCredentialHint, useAdminLocale: useAdminLocaleHook });

  if (loadState.status === "loading") return <p role="status">{t("Loading saved settings…")}</p>;
  if (loadState.status === "error") return <p role="alert">{t(loadState.message)}</p>;

  return (
    <>
      {/* Same `jini-settings-byok` section wrapper `ExecutionTab` puts around its provider picker and
          form, so the form inherits the spacing the shared stylesheet already defines for it. */}
      <section className="jini-settings-section jini-settings-byok">
        <div className="visitor-inline-field">
          <label htmlFor={providerSelectId}>{t("Provider")}</label>
          <select id={providerSelectId} className="jini-input visitor-compact-select" value={visitorPresetId(preset)}
            onChange={(event) => selectPresetById({ presetId: event.target.value })}
            {...agentHandle({ handle: "ai-assistant-visitor-provider" }, { role: "field", label: "Visitor assistant provider" })}>
            {preset ? null : <option value="" disabled>{t("Custom endpoint")}</option>}
            {providerGroups.map((group) => (
              <optgroup key={group.label} label={t(group.label)}>
                {group.options.map(({ preset: option, configured }) => (
                  <option key={option.id} value={option.id}>
                    {configured ? t("{name} (configured)").replace("{name}", () => option.title) : option.title}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

      {/* `canTestConnection` left at its default (true): the probe is real here. It posts the typed
          key to the same admin route the Settings screen uses, so it answers "is this key good?"

          `apiKeyActions` / `apiKeyFooter` / `modelFooter` / `collapseAdvanced` are slots added
          UPSTREAM in `@jini-ai/ui` for this screen rather than a fork of the component — the standing
          decision on this workstream. Show sits on the key's own line, Test key + Save key in a row
          under it (owner, 2026-10-09); their results go directly under that; "Save model settings" sits directly under Model;
          Base URL and Max tokens (rarely changed) fold behind "Advanced" after Model. */}
      <ByokProviderForm
        presets={DEFAULT_PROVIDER_PRESETS}
        config={config}
        onConfigChange={editConfig}
        preset={preset}
        modelDiscovery={discovery}
        connectionTest={
          connectionTest.status === "error"
            ? { ...connectionTest, message: t(connectionTest.message) }
            : connectionTest
        }
        onTestConnection={() => void runTestConnection()}
        // Tells the shared form that the empty key field is not a missing required field, so
        // "Test connection" stops being permanently disabled on a screen whose key lives on the
        // server. Only affects the emptiness check for `apiKey`; base URL and model still validate.
        // `hasUsableKey` rather than "a key is stored": a key stored for another endpoint cannot be
        // probed here, so after a provider switch the field is genuinely required again.
        apiKeyStoredExternally={hasUsableKey}
        deferMissingFeedback
        apiKeyPlaceholder={apiKeyPlaceholder}
        collapseAdvanced
        apiKeyActions={
          <VisitorCredentialKeyActions
            config={config}
            saveState={saveState}
            hasUsableKey={hasUsableKey}
            discovery={discovery}
            saveKey={saveKey}
            runKeyTest={runKeyTest}
            stored={stored}
            storedKeyIsForOtherEndpoint={storedKeyIsForOtherEndpoint}
            t={t}
          />
        }
        apiKeyFooter={
          <VisitorCredentialKeyFooter
            saveState={saveState}
            stored={stored}
            storedKeyIsForOtherEndpoint={storedKeyIsForOtherEndpoint}
            discovery={discovery}
            t={t}
          />
        }
        modelFooter={
          <VisitorCredentialSettingsFooter
            dirty={dirty}
            settingsSaveState={settingsSaveState}
            saveSettings={saveSettings}
            t={t}
          />
        }
        />
      </section>
    </>
  );
}

export function BoundVisitorCredentialForm(props: Omit<VisitorCredentialFormProps, "useStoredCredentialHintHook" | "useAdminLocaleHook">) {
  return <VisitorCredentialForm {...props} useStoredCredentialHintHook={useStoredCredentialHint} useAdminLocaleHook={useAdminLocale} />;
}

/**
 * Bridges `AiAssistant`'s own `locale` to the mounted `I18nProvider`'s active locale. Renders
 * nothing; see `../../integrations/jini-admin/settings-locale-sync.hooks.ts` for the full rationale (an
 * uncontrolled `initialLocale` prop that only applies at mount) — same shape as
 * `features/settings/SettingsUi.tsx`'s own `SettingsLocaleSync`.
 *
 * @complexity O(1) — one equality check per render, no iteration.
 * @overallScore 100
 */
function AiAssistantLocaleSync({
  locale,
  useAiAssistantLocaleSyncHook,
}: {
  locale: string;
  /** Dependency injection seam for tests — same convention as `PostsProps.usePostsHook`. */
  useAiAssistantLocaleSyncHook: typeof useWiredSettingsLocaleSync;
}) {
  useAiAssistantLocaleSyncHook({ locale });
  return null;
}

/** The "admin" tab's body: the three switches, then execution mode, then the daemon restart. */
function AdminAssistantTabPanel(props: AdminExecutionModeProps & { t: Translate }) {
  const { t } = props;
  return (
    <>
      {/* The three switches first, in one group (owner, 2026-10-09): subagents and permanent
          deletes used to sit under the whole CLI grid, a long scroll from the top. */}
      <div className="assistant-toggles">
        <AdminAssistantSwitch t={t} InfoTip={InfoTip} useAdminAssistantSwitchHook={useAdminAssistantSwitch} />
        <AdminSubagents t={t} {...adminSubagentsBindings} />
        <AdminPermanentDeletes t={t} {...adminPermanentDeletesBindings} />
      </div>
      <AdminExecutionMode {...props} />
      <AssistantDaemonRestart t={t} useAssistantDaemonRestartHook={useWiredAssistantDaemonRestart}
        useRestartAllowedHook={useHostAssistantRestartAllowed}
        description={t(
          "The Local CLI mode above runs as its own process on the server. Tovu already retries it automatically after a crash — use this only if you don't want to wait for that."
        )} />
    </>
  );
}

interface AiAssistantProps extends Pick<AdminExecutionModeProps, "useAdminLocaleHook" | "useTovuSettingsExecutionHook" | "useExecutionPolicy" | "useAdminExecutionModeHook" | "useAdminExecutionCredentialHook"> {
  useAdminThemeBoundaryHook: typeof useAdminThemeBoundary;
  useAiAssistantTabHook: typeof useAiAssistantTab;
  useWiredAdminLocaleHook: typeof useWiredAdminLocale;
  useAiAssistantLocaleSyncHook: typeof useWiredSettingsLocaleSync;
  /** Required controller hook; panels.tsx supplies the live binding and tests inject a fake. */
  useAiAssistantHook: typeof useWiredAiAssistant;
  /**
   * The `?tab=` query value from `panels.tsx`'s `ai-assistant` route (`URLSearchParams.get` returns
   * `null` when the param is absent). Drives which tab the inline shell opens on — same seam and same
   * `requestedTabId` reasoning as `SettingsUi.tsx`'s own `tabId` prop.
   */
  tabId?: string | null;
}

export function AiAssistant(props: AiAssistantProps) {
  const { tabId } = props;
  const themeBoundary = props.useAdminThemeBoundaryHook({}, {});
  const { settings, loadError, saveError, saving, setPublicEnabled, setWidget } = props.useAiAssistantHook();
  const { activeTabId, onTabChange } = props.useAiAssistantTabHook({ tabId });

  /**
   * The one `useWiredAdminLocale()` call for this whole screen — every subcomponent below (
   * `AdminAssistantSwitch`, `AdminExecutionMode`, `RoadmapChecklist`, `VisitorCredentialForm`, and
   * that last one's own `VisitorCredentialKeyFooter`) takes the resulting `t` as a prop rather than
   * calling the hook itself, so switching the Language setting re-fetches once here, not once per
   * subcomponent — same "take `t` as a prop" shape `features/settings/SettingsUi.tsx`'s own
   * `AboutPanel({ t })` uses, for the same reason (a component that isn't a descendant of the
   * `I18nProvider` mounted below can't call that package's own `useT()`).
   */
  const locale = props.useWiredAdminLocaleHook();
  const t = createAiAssistantTranslator({ locale });

  if (loadError) return <div className="notice error">{loadError}</div>;
  if (!settings) return <div className="notice">{t("Loading AI assistant settings…")}</div>;

  /**
   * Two tabs, split by WHOSE assistant each one configures — not by kind of control.
   *
   * Grouping by kind (all switches on one tab, all credentials on another) was the obvious
   * alternative and is wrong here: the whole defect this screen is being restructured to fix is that
   * an operator could not tell the visitor assistant and the admin assistant apart, so a layout that
   * interleaves them would preserve exactly the confusion the copy is spending words undoing. The
   * public on/off switch and the site's key belong together because they are two halves of one
   * question ("can visitors use this, and with what"), and the roadmap sits with them because every
   * gap it lists — cost caps, live spend — is about visitor traffic, not about the admin dock.
   */
  const tabs: SettingsDialogTab[] = [
    {
      id: "visitor",
      label: t("Visitor's AI Assistant"),
      title: t("Visitor's AI Assistant"),
      subtitle: t("The assistant your published site offers to readers."),
      icon: (
        <TabIcon>
          <circle cx="9" cy="9" r="6.5" />
          <path d="M2.5 9h13M9 2.5c1.8 2 2.7 4.2 2.7 6.5S10.8 15 9 15.5C7.2 15 6.3 11.3 6.3 9S7.2 4.5 9 2.5z" />
        </TabIcon>
      ),
      // Status pill, then numbered steps (provider/key, widget, enable). See `VisitorAssistantPanel`.
      // Card-free like before (see `styles.css`'s `--page-flow` flattening block): one form on the
      // page's own background rather than a stack of boxes.
      // Inner tabs (owner, 2026-10-22): "AI provider" is this panel unchanged; "Visitor tools" is the
      // per-tool Auto | Ask first | Off list. See `VisitorAssistantTabs`.
      panel: (
        <VisitorAssistantTabs t={t} {...visitorAssistantTabsBindings} toolsPanel={<VisitorToolsPanel t={t} {...visitorToolsPanelBindings} />} providerPanel={
          <VisitorAssistantPanel t={t} CredentialForm={BoundVisitorCredentialForm} InfoTip={InfoTip}
            useVisitorCredentialFormHook={useWiredVisitorCredentialForm} useVisitorAssistantPanelHook={useVisitorAssistantPanel}
            controller={{ settings, saving, saveError, setPublicEnabled, setWidget }} />
        } />
      ),
    },
    {
      id: "admin",
      label: t("Admin AI Assistant"),
      title: t("Admin AI Assistant"),
      subtitle: t("The assistant in this admin, for signed-in administrators."),
      icon: (
        <TabIcon>
          <rect x="3" y="5" width="12" height="9" rx="2.5" />
          <path d="M9 5V2.5M6.5 9v.01M11.5 9v.01M7 12h4" />
        </TabIcon>
      ),
      panel: <AdminAssistantTabPanel {...props} t={t} />,
    },
    {
      id: "roadmap",
      label: t("Not built yet"),
      title: t("Not built yet"),
      subtitle: t("Operator controls that are planned but not implemented."),
      icon: (
        <TabIcon>
          <path d="M9 2.5v6.5l4 2.2" />
          <circle cx="9" cy="9" r="6.5" strokeDasharray="2.4 2.2" />
        </TabIcon>
      ),
      /**
       * Its own tab rather than a trailing accordion on the visitor tab.
       *
       * Worth stating why, because the original placement had a real argument behind it: the roadmap
       * sat directly under the enable switch so that somebody about to turn the assistant on would
       * read "no cost ceiling, no live spend view" in the same glance as the switch itself. That
       * argument was sound when this screen was one column. It stops working once the visitor tab
       * also carries a credential form — the gaps end up below a fold, after the thing an operator
       * actually came to do, which is worse than a tab they can see the label of from the top.
       *
       * The label stays blunt ("Not built yet") specifically so the tab strip keeps doing the
       * disclosure job the accordion used to do. A softer label like "Roadmap" would hide it.
       */
      panel: <RoadmapChecklist t={t} />,
    },
  ];

  const subtitle = resolveAiAssistantTabSubtitle({ tabs, activeTabId });

  return (
    <div className="page ai-assistant-page">
      <div className="page-header">
        <div className="page-header-text">
          {/* Reuses the exact nav vocabulary (`admin-nav-i18n.ts`'s `ES` dict) rather than a second,
              independent translation of the same two words — "Overview" and "AI Assistant" are the
              sidebar's own kicker/label for this screen. */}
          <p className="page-kicker">{translateAdminNavLabel({ locale: locale, key: "Overview" })}</p>
          <h1 className="page-title">{translateAdminNavLabel({ locale: locale, key: "AI Assistant" })}</h1>
          <p className="page-description">{subtitle}</p>
        </div>
      </div>

      {/*
        Same shell, same props, and the same `presentation="inline"` page mode `features/settings/SettingsUi.tsx`
        already uses — so this screen inherits that tab chrome rather than growing a second, similar-
        but-different one. `I18nProvider` is required, not decorative: `ByokProviderForm` and the shell
        both call `useT()`, and without a provider above them their strings fall back to raw keys.
        `syncDocumentAttributes={false}` for the identical reason SettingsUi documents — only this
        panel's content is translated, so claiming a document-wide language would misinform assistive
        tech about the untranslated rest of the admin.

        `initialLocale={locale}`, not the hardcoded `"en"` this used to read — `SETTINGS_DIALOG_DICTIONARIES`
        already ships an `es` dictionary (the same one `SettingsUi.tsx`'s own mount uses), so this is
        what makes `ByokProviderForm`'s/`SettingsDialogShell`'s OWN internal chrome (field labels,
        hints, "Test connection", the shell's tab-strip chrome) follow the operator's Language setting
        too, not just the literal strings this file passes in as props above.
      */}
      <I18nProvider initialLocale={locale} dictionaries={SETTINGS_DIALOG_DICTIONARIES} fallbackLocale="en" syncDocumentAttributes={false}>
        <AiAssistantLocaleSync locale={locale} useAiAssistantLocaleSyncHook={props.useAiAssistantLocaleSyncHook} />
        {/*
          Classic's light pin is REQUIRED, not cosmetic. With the attribute absent entirely the shell's stylesheet falls
          through to its dark variant, which is why this panel rendered dark inside an otherwise-light
          admin. Pinned to light rather than wired to a setting because this screen has no appearance
          control of its own and Classic's dark paint here was never verified. Glass follows the
          document's resolved scheme through the shared controller at this same boundary.

          `--page-flow` opts out of `.settings-ui-section`'s full-height layout; see that modifier's
          comment in styles.css for the nested-scroller trap it exists to avoid.
        */}
        <div className="settings-ui-section settings-ui-section--page-flow" {...themeBoundary}>
          <SettingsDialogShell
            tabs={tabs}
            presentation="inline"
            className="jini-tabbed-dialog--inline"
            fullscreenEnabled={false}
            activeTabId={activeTabId}
            onActiveTabIdChange={onTabChange}
          />
        </div>
      </I18nProvider>
    </div>
  );
}

/** An unrecognized saved endpoint keeps the select on its custom-endpoint placeholder. */
function visitorPresetId(preset: VisitorCredentialFormController["preset"]): string {
  return preset?.id ?? "";
}
