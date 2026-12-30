import { DISPOSABLE_RETENTION } from "@tovu/contracts/disposable-retention";
import { AGENT_BEHAVIOR_NAMESPACE, AGENT_BEHAVIOR_SWITCHES } from "@tovu/contracts/agent-behavior";
import { CREDENTIAL_MESSAGE_POLICY } from "@tovu/contracts/credential-message-policy";
import { withVisitorAssistantSettings } from "./visitor-assistant-settings-tools.js";
import { withSiteTitleFacts, type SiteTitleReadDeps } from "./site-title-read-tools.js";
import { toolMetadata } from "@jini-ai/core/tool-metadata/settings";
import { buildUiLocalesRegistrations, uiLocalesDerivedRisk, type UiLocalesToolDeps } from "@jini-ai/cms/settings/site/ui-locales-tool";
import { ADMIN_LOCALES } from "@tovu/contracts/admin-locales";
import { withToolMetadata } from "@jini-ai/core";
import { ASSISTANT_EXECUTION_APPROVAL_SETTINGS, BYOK_HARNESS_KEY, EXECUTION_NAMESPACE } from "../../contracts/headless/index.js";
import { ASSISTANT_PERMANENT_DELETES_NAMESPACE, ASSISTANT_PERMANENT_DELETES_WRITE_REASON } from "../../contracts/headless/index.js";
import { ASSISTANT_SUBAGENTS_NAMESPACE, ASSISTANT_SUBAGENTS_WRITE_REASON } from "@tovu/contracts/assistant-subagents-policy";
/**
 * @file Settings' agent-tool registrations — adapted from `@jini-ai/core/settings`.
 *
 * The package owns the catalog, validation and writes. This host adapter supplies the shared
 * validation for assistant execution settings and the existing site-title validator.
 * It contributes those tools through the same registration seam used before value writes existed.
 *
 * Converted to the standard `registerToolContributor` pattern 2026-08-17, the last domain to do so —
 * see `assistant/tool-registrations.ts`'s own former `settings` `DOMAIN_SLICES` entry (now removed)
 * for the full trace of why this was a genuinely different shape of blocker than every other
 * conversion in this rollout, not just a later-scheduled one. Short version: `settings` itself had NO
 * edge into `assistant` before this file's `contributeSettingsTools()` below — the blocker was that 3
 * OTHER files inside `assistant/` (`public-assistant-settings.ts`, `custom-instructions.ts`,
 * `execution-mode-settings.ts`) value-imported `features/settings`'s engine functions directly
 * (`getEffective`/`resolveDefinitionRaw`/`registerDefinitions`/`set`/`ensureSettingDefinitions`),
 * which would have closed a 2-node `[assistant, features/settings]` cycle the moment this file added
 * the reverse `features/settings -> assistant` edge below. Those 3 files now take those 5 functions
 * (plus the `SCOPE_BIT`/`INSTRUCTIONS_NAMESPACE` constants, injected for uniformity with the rest of
 * each file's deps surface) as injected deps fields instead of static imports — the same Option-B-style
 * technique `GitHub account lookup`'s `extractGitHubLogin`, `legacy settings dual-read`'s legacy-table
 * imports, and `assistant/site/*`'s `listPublishedPosts` already use elsewhere in this rollout —
 * wired to the real `features/settings` implementations at the composition root
 * (`RouteDeps.getEffective`/`.set`/`.instructionsNamespace` in `server/routes/types.ts`, populated
 * once in both `apps/website/src/server/runtime/composition/app.ts`/`apps/website/src/server/runtime/composition/deps.ts`; the boot-time `ensure*` registrars' own
 * `resolveDefinitionRaw`/`registerDefinitions`/`scopeBit`/`ensureSettingDefinitions` fields populated
 * at each of their 2+2 call sites in the same 2 files). `check:architecture` confirms 0 module cycles
 * / largest SCC 0 with `settings` wired this way.
 */
import type { ToolContributor } from "@jini-ai/core";
import type { ToolRegistration } from "@jini-ai/core";
import { buildSettingsRegistrations as buildCmsSettingsRegistrations, AGENT_WRITE_CONFIRMATION_SETTINGS, AGENT_WRITE_DENIED_SETTINGS, settingsDerivedRisk, type AgentSettingWriteRule } from "@jini-ai/core/settings";
import { approvalToolHandler, settingsApprovalToolHandler } from "#src/contracts/core/human-confirm";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { validateRuntimeSelection } from "@jini-ai/agent-runtime";
import { DEDICATED_SETTINGS_WRITERS, set } from "./settings-write-policies.js";
import { buildSettingsResetRegistrations, settingsResetRisk } from "./reset-tool.js";
import { ADMIN_INTERFACE_NAMESPACE, CHAT_AGENT_PLUGINS_KEY, USE_CLAUDE_IN_CHROME_KEY } from "@jini-ai/cms/settings/site/admin-interface";
import { CHAT_EXECUTION_KEYS, prepareChatExecutionWrite } from "@jini-ai/cms/settings/site/chat-execution-write";
import { MAIL_PROVIDER_NAMESPACE, MAIL_TEST_MODE_KEY } from "@jini-ai/cms/settings/site/mail-provider";
import { settingsConfirmWrite, type SettingsConfirmWriteCopy } from "@jini-ai/cms/settings/site/settings-confirm-write";

import type { AssistantAgentInventory } from "#src/assistant/agents";
import type { SettingsToolDeps as SiteSettingsToolDeps } from "@jini-ai/cms/settings/site/tool-deps";

/** The settings tools' deps bound to this host's full chat-picker inventory. */
export type SettingsToolDeps = SiteSettingsToolDeps<AssistantAgentInventory> & SiteTitleReadDeps & { assistantSettingsReady?: Promise<unknown> };

/** Where visitors' form answers go: delivery bindings send every new submission to outside
 * destinations, and the receiver collects a static site's submissions. Both always ask, because a
 * plugin's saved escalation grant was given for execution settings, not for routing answers. */
const FORMS_NAMESPACE = "core.forms";
const FORM_ROUTING_SETTINGS: readonly AgentSettingWriteRule[] = [
  { namespace: FORMS_NAMESPACE, key: "deliveryBindings", reason: "Changes where new form submissions are sent" },
  { namespace: FORMS_NAMESPACE, key: "receiver", reason: "Changes which receiver collects your published site's form submissions" },
];

/** Which mail provider sends changes where every email goes; only the approval-gated
 * `mail_set_provider` tool (never rememberable) may change the provider. */
const MAIL_SETTINGS_WRITE_DENIALS: readonly AgentSettingWriteRule[] = [
  { namespace: "core.mail", key: "provider", reason: "The mail provider changes only through mail_set_provider." },
];

/** Model and effort are ordinary picker choices: they stay listed below so the picker's own checks
 * run on every write, but they open no card. */
const CARDLESS_CHAT_KEYS: ReadonlySet<string> = new Set(["localCli.model", "localCli.reasoning"]);

/** Only a redirect is a send, so capture, off and clearing open no card (see `confirmWrite`). */
const MAIL_TEST_MODE = { namespace: MAIL_PROVIDER_NAMESPACE, key: MAIL_TEST_MODE_KEY };

/** A redirect without an address is left to the write check, which refuses it. @complexity O(1). */
function isMailRedirect({ value }: { value: unknown }): boolean {
  const next = value as { mode?: unknown; to?: unknown } | null | undefined;
  return next?.mode === "redirect" && typeof next.to === "string";
}

/** Host-owned assistant configuration: changes are possible only after a human card.
 * Credentials are not settings: core.execution intentionally omits byok.apiKey; provider
 * credentials, OAuth state and external-MCP grants use their own repositories. */
export const TOVU_CONFIRMATION_SETTINGS: readonly AgentSettingWriteRule[] = [
  ...AGENT_WRITE_CONFIRMATION_SETTINGS,
  ...ASSISTANT_EXECUTION_APPROVAL_SETTINGS.filter(rule => rule.key !== "localCli.agentId"),
  ...CHAT_EXECUTION_KEYS.map(key => ({ namespace: "core.execution", key, reason: "Changes your chat agent, model or thinking effort for the next turn" })),
  { namespace: ADMIN_INTERFACE_NAMESPACE, key: CHAT_AGENT_PLUGINS_KEY, reason: "Changes your Agent plugins mode (Auto / Ask first / Off)" },
  { namespace: ADMIN_INTERFACE_NAMESPACE, key: USE_CLAUDE_IN_CHROME_KEY, reason: "Lets the assistant control your own Chrome browser, including sites you are logged into (Claude in Chrome)" },
  // Clearing an override can also shorten retention, so require a fresh confirmation for any change.
  { ...DISPOSABLE_RETENTION, reason: "Changes when automatic cleanup removes old diagnostic logs and temporary export files (0 turns cleanup off)" },
  ...FORM_ROUTING_SETTINGS,
  ...AGENT_BEHAVIOR_SWITCHES.filter(({ confirm }) => confirm).map(({ key, label }) => ({ namespace: AGENT_BEHAVIOR_NAMESPACE, key, reason: label })),
  { ...CREDENTIAL_MESSAGE_POLICY, reason: "Disables the rule that blocks chat messages containing credentials" },
  { ...MAIL_TEST_MODE, reason: "Sends all site email, including sign-in links, to one address" },
];

/** The settings card's wording (`settingsConfirmWrite` builds the card; the words are the host's). */
const SETTINGS_CONFIRM_COPY: SettingsConfirmWriteCopy = {
  errorCode: "SETTINGS",
  setTitle: "Change this assistant setting?",
  clearTitle: "Clear this assistant setting override?",
  descriptionSuffix: ". This change requires your confirmation every time.",
  clearProposed: "Fall back to the next layer or default",
  confirmLabel: "Confirm change",
  labels: { plugin: "Plugin", pluginVersion: "Plugin version", setting: "Setting", scope: "Scope", resultingSelection: "Resulting chat selection" },
};

/** What the assistant's generic setting tools may never write or clear. */
function assistantDeniedSettings(routeDeps: SettingsToolDeps): readonly AgentSettingWriteRule[] {
  return [...(routeDeps.extraDeniedSettings ?? []), { namespace: "core.consent", reason: "Cookie consent changes require consent_update_settings and consent_publish_settings with a human confirmation card." }, { namespace: ASSISTANT_SUBAGENTS_NAMESPACE, reason: ASSISTANT_SUBAGENTS_WRITE_REASON }, { namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE, reason: ASSISTANT_PERMANENT_DELETES_WRITE_REASON }, ...MAIL_SETTINGS_WRITE_DENIALS,
    // `settings_clear_value` calls the package's `clear`, which would restore the built-in default.
    ...DEDICATED_SETTINGS_WRITERS.map(({ namespace, key, reason }) => ({ namespace, key, reason }))];
}

/** Personal grants belong to the person: a saved plugin grant must never silently flip Ask first
 * to Auto, clear an Off override, or grant control of the person's logged-in Chrome. Every access
 * change below uses a fresh common card, including execution settings and privacy/instructions. */
/** Wires the generic cms tools to the host's authenticated card transport and title validator.
 * Card parameters carry only a decision, never replacement setting coordinates or values.
 * @complexity O(t) registration construction; one bounded card exchange per protected write. */
export function buildSettingsRegistrations(routeDeps: SettingsToolDeps, surfaces: AssistantSurfaceDeps): ToolRegistration[] {
  const writeValidation = { surfaces, routeDeps, validateRuntimeSelection, copy: SETTINGS_CONFIRM_COPY };
  const confirm = settingsConfirmWrite({ ...writeValidation, approvalToolHandler });
  const direct = settingsConfirmWrite({ ...writeValidation,
    approvalToolHandler: (steps, options) => settingsApprovalToolHandler(steps, { ...options, isDirect: () => true }),
  });
  const confirmExecution = (...args: Parameters<typeof confirm>) => {
    const [request] = args;
    if (request.namespace === EXECUTION_NAMESPACE && request.key === BYOK_HARNESS_KEY) return confirm(...args);
    // The execution picker still validates the resolved selection and current actor before writing.
    const isExecutionChoice = ASSISTANT_EXECUTION_APPROVAL_SETTINGS.some(({ namespace, key }) => namespace === request.namespace && key === request.key);
    return isExecutionChoice ? direct(...args) : confirm(...args);
  };
  // The chat-selection how-to lives in search metadata. Host title facts and visitor settings extend the catalog copy.
  return withToolMetadata({ metadata: toolMetadata, registrations: buildCmsSettingsRegistrations({
    ...routeDeps,
    extraDeniedSettings: assistantDeniedSettings(routeDeps),
    setValue: routeDeps.set ?? set,
    confirmationSettings: TOVU_CONFIRMATION_SETTINGS,
    confirmWrite: async (request, options) => {
      if (request.namespace === CREDENTIAL_MESSAGE_POLICY.namespace && request.key === CREDENTIAL_MESSAGE_POLICY.key && request.value === true) return true;
      if (request.namespace === "core.execution" && CARDLESS_CHAT_KEYS.has(request.key)) {
        await prepareChatExecutionWrite({ deps: routeDeps, request, validateRuntimeSelection });
        return true;
      }
      if (request.namespace === MAIL_TEST_MODE.namespace && request.key === MAIL_TEST_MODE.key && !isMailRedirect({ value: request.value })) return true;
      return confirmExecution(request, options);
    },
  }).map(registration => withSiteTitleFacts({ registration, deps: routeDeps }))
    .map(registration => withVisitorAssistantSettings({ registration, deps: routeDeps })) });
}

/**
 * Contributes Settings' AI tools to the assistant's catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`, not by importing this
 * module. `assistant/tool-registrations.ts` no longer imports `buildSettingsRegistrations`/
 * `settingsDerivedRisk` by name, and `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts` no longer inlines this
 * `registerToolContributor` call itself — this is the seam that replaced both, the same shape every
 * other domain in this rollout uses (see this file's header for why `settings` needed the 3 side-door
 * files fixed first rather than converting directly).
 */
export function contributeSettingsTools(): ToolContributor<SettingsToolDeps, AssistantSurfaceDeps> {
  return {
    domain: "settings",
    build: (deps, surfaces) => [
      ...buildSettingsRegistrations(deps, surfaces),
      ...buildSettingsResetRegistrations({ deps, surfaces, denied: [...AGENT_WRITE_DENIED_SETTINGS, ...assistantDeniedSettings(deps)] }),
    ],
    risk: new Map([...settingsDerivedRisk, ...settingsResetRisk]),
  };
}

/**
 * Supplies locale discovery under its own domain, preserving the package-owned settings tools.
 * The package tool is neutral: the host binds its offered admin locales (`ADMIN_LOCALES`, product
 * copy shared with the selector) and its tool metadata (search vocabulary, approval) here.
 * @returns A contributor installed at both assistant composition roots.
 * @complexity O(1).
 * @example registerToolContributor(contributeUiLocalesTools())
 */
export function contributeUiLocalesTools(): ToolContributor<Omit<UiLocalesToolDeps, "locales">, unknown> {
  return {
    domain: "settings-ui-locales",
    build: (deps) => withToolMetadata({ registrations: buildUiLocalesRegistrations({ ...deps, locales: ADMIN_LOCALES }), metadata: toolMetadata }),
    risk: uiLocalesDerivedRisk,
  };
}
