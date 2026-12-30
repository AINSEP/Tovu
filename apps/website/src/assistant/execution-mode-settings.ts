import { EXECUTION_NAMESPACE, BYOK_HARNESS_KEY, BUILTIN_BYOK_HARNESS, LOCAL_BYOK_HARNESS } from "../contracts/headless/index.js";
import { EXECUTION_PROVIDER_KEYS_KEY } from "@tovu/contracts/execution-provider-keys";
import type { UUID } from "@jini-ai/core/primitives";
import { VENDOR_API_BASE_URLS } from "@jini-ai/integrations/media-providers/catalog";
import { ASSISTANT_PERMANENT_DELETES_NAMESPACE, ASSISTANT_PERMANENT_DELETES_KEY } from "../contracts/headless/index.js";
import { ASSISTANT_SUBAGENTS_NAMESPACE, ASSISTANT_SUBAGENTS_KEY, ASSISTANT_CLI_PERMISSIONS_KEY } from "@tovu/contracts/assistant-subagents-policy";
import { CHAT_HISTORY_COMPACTION_NAMESPACE, CHAT_HISTORY_COMPACTION_KEY } from "@tovu/contracts/assistant-chat-history-policy";
import { ASSISTANT_LIVE_CHATS_NAMESPACE, ASSISTANT_ALWAYS_ON_KEY, ASSISTANT_STOP_ON_EXIT_KEY } from "@tovu/contracts/assistant-live-chat-policy";
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { ResolvedProviderCredential } from "@jini-ai/agent-runtime/providers/credentials";
import { SCOPE_BIT, type SettingsRepoPort, type getEffective } from "@jini-ai/core/settings";
import { type EnsureSettingDefinitionsDeps, type SettingDefinitionSpec } from "../features/settings/index.js";

/**
 * @file Boot-time `core.execution.*` setting-definition registration for the
 * admin "Execution mode" tab (Local CLI vs. BYOK — `@jini-ai/ui`'s
 * `ExecutionTab`, mounted by `apps/admin/src/features/settings/SettingsUi.tsx`).
 *
 * This is deliberately the ONLY piece of custom server code the execution
 * tab's ledger persistence needs. Unlike `comments/settings.ts` /
 * `seo/settings.ts` / `assistant/public-assistant-settings.ts`, there is no
 * bespoke `getExecutionModeSettings`/`setExecutionModeSettings` pair and no
 * dedicated `admin.execution.manage` permission here: `apps/admin/src/lib/
 * execution-settings.ts` reads and writes these keys directly through the
 * generic SPEC-007 ledger routes (`getSettingsEffective`/`setSetting`), the
 * same "raw ledger browser" surface every namespace already exposes, gated
 * by the ledger's own scope-derived `settings.workspace.write` check. The
 * curated tab is a nicer UI over that same generic store, not a second one —
 * matching that file's own header comment. All this module owns is making
 * sure the namespace has registered definitions to write into, since SPEC-007
 * rejects a value for any key with none (the bug this file fixes: saving
 * previously failed with "setting 'core.execution.byok.model' was not found").
 *
 * OWNER KIND: `core`, not `site`. Execution mode is a platform-level
 * capability (which agent runtime backs the ADMIN's own assistant), not
 * per-site content — mirrors the settings migration's
 * `core.presentation.activeThemeId` (the one other `ownerKind: "core"`
 * registration in this codebase): `workspaceId: null` at the DEFINITION
 * level (the namespace-fence CHECK requires this for `owner_kind='core'`),
 * while `scopes: SCOPE_BIT.workspace` still lets each workspace hold its own
 * VALUE row — the same split `core.presentation.activeThemeId` uses with
 * `SCOPE_BIT.global` instead. Execution mode picks the workspace bit (not
 * global) because the pre-existing canary already scoped its writes to
 * `"workspace"` ("one operator's endpoint choice doesn't silently become
 * every workspace's" — `execution-settings.ts`'s own prior comment) and nothing
 * in the original implementation had reason to widen that. The native composer's
 * agent/model/effort now additionally allow user overrides, so one person's selection
 * can change without changing the workspace default or another person's picker.
 *
 * The ledger stores non-secret execution settings only.
 * Personal API keys are stored separately through the server-side vault.
 */

export const LOCAL_CLI_AGENT_SETTING = { namespace: EXECUTION_NAMESPACE, key: "localCli.agentId" } as const;

/**
 * Sentinel for `maxTokens: undefined` ("use the model's own default").
 * `validateDefinitionInput` (`Jini packages/core/src/settings/settings.ts`) rejects a null
 * `default_json` for EVERY non-secret definition, full stop — there is no
 * nullable-schema carve-out in the actual write-service check, whatever the
 * ADR-028 §6 prose says about "may be JSON null iff nullable" (confirmed by
 * `Jini packages/core/src/settings/__tests__/settings.registration.test.ts`'s own
 * "rejects a null default for a non-secret definition (totality)" case).
 * Mirrors `comments/settings.ts`'s identical `CLOSE_AFTER_DAYS_NEVER_SENTINEL`
 * pattern; `0` is the natural sentinel here because `@jini-ai/ui`'s
 * `parseMaxTokens` (`Jini packages/ui/src/features/execution/rules.ts`) already treats 0 as
 * meaningless — it rejects zero, negatives, and non-integers alike as
 * `undefined` rather than storing them — so `0` can never collide with a
 * real user-entered cap.
 */
const MAX_TOKENS_UNSET_SENTINEL = 0;
/** The provider APIs a saved setting may name; the first is the default. */
const BYOK_PROTOCOLS = ["anthropic", "openai", "azure", "google"] as const;

type ExecutionSettingKey =
  | "mode"
  | typeof BYOK_HARNESS_KEY
  | "byok.protocol"
  | "byok.providerId"
  | "byok.baseUrl"
  | "byok.model"
  | "byok.maxTokens"
  | typeof EXECUTION_PROVIDER_KEYS_KEY
  | "localCli.agentId"
  | "localCli.model"
  | "localCli.reasoning";

/** Narrows the shared spec's open `key: string` to this namespace's own key
 *  union, so a typo here is a compile error rather than a definition
 *  registered under a key nothing reads.
 * The registered `core.execution.*` definitions. No `byok.apiKey` — see
 *  this file's header. Scope is the shared default (workspace): one operator's
 *  endpoint choice doesn't silently become every workspace's. The three composer axes also
 *  admit a user override: each person's picker inherits the existing workspace default. */
const EXECUTION_DEFINITIONS: readonly SettingDefinitionSpec<ExecutionSettingKey>[] = [
  { key: EXECUTION_PROVIDER_KEYS_KEY, schema: { type: "boolean" }, defaultValue: true, scopes: SCOPE_BIT.user },
  { key: BYOK_HARNESS_KEY, schema: { type: "enum", values: [BUILTIN_BYOK_HARNESS, LOCAL_BYOK_HARNESS] }, defaultValue: BUILTIN_BYOK_HARNESS, scopes: SCOPE_BIT.user },
  { key: "mode", schema: { type: "enum", values: ["local-cli", "byok"] }, defaultValue: "local-cli" },
  {
    key: "byok.protocol",
    schema: { type: "enum", values: [...BYOK_PROTOCOLS] },
    defaultValue: "anthropic",
  },
  // `null` selects the custom/manual endpoint rather than a preset (mirrors
  // `@jini-ai/ui`'s `ByokConfig.providerId` contract) — nullable, but the
  // registered default is the non-null string "anthropic" (ADR-028 totality).
  { key: "byok.providerId", schema: { type: "string", nullable: true }, defaultValue: "anthropic" },
  { key: "byok.baseUrl", schema: { type: "string" }, defaultValue: VENDOR_API_BASE_URLS.anthropic },
  { key: "byok.model", schema: { type: "string" }, defaultValue: "" },
  // See `MAX_TOKENS_UNSET_SENTINEL`'s doc comment for why this is a plain
  // (non-nullable) number definition defaulting to the sentinel rather than
  // a nullable schema defaulting to `null`.
  { key: "byok.maxTokens", schema: { type: "number" }, defaultValue: MAX_TOKENS_UNSET_SENTINEL },
  // Which detected CLI runs the admin assistant's prompts. Empty string is
  // "none picked yet" — `@jini-ai/ui` models that as `agentId: null`, but a
  // non-null default is required (ADR-028 totality), and `""` is not a legal
  // agent id, so it cannot collide with a real selection.
  { key: LOCAL_CLI_AGENT_SETTING.key, schema: { type: "string" }, defaultValue: "", scopes: SCOPE_BIT.workspace | SCOPE_BIT.user },
  // The model for the SELECTED agent only.
  //
  // `@jini-ai/ui`'s `LocalCliConfig.modelByAgentId` is a per-agent MAP, so
  // switching agents and back preserves each one's own pick. That map is not
  // persisted as a map here, and deliberately so: storing it would need
  // another `{type:"json"}` definition, and ADR-PIPE-008 Enforcement is
  // normative that this variant is reserved for genuinely unbounded,
  // list-shaped data with no scalar decomposition available (as of this
  // comment: `site.seo.robots_rules`, `core.analytics.excludedPaths`,
  // `core.analytics.excludedIpRanges` — see `Jini packages/core/src/settings/types.ts`'s
  // `SettingValueSchema` doc comment) — a per-agent map keyed by an operator's
  // own agent ids is not that; it is a scalar-decomposable field encoded as
  // JSON to skip the decomposition work, which is exactly what the rule
  // blocks. Encoding the map as a JSON *string* would be the same escape
  // hatch with the type check laundered off, which is worse, not better.
  //
  // Consequence, stated rather than hidden: the per-agent map is live for as
  // long as the tab is open, but a reload restores only the selected agent's
  // model. Picking a different agent then shows that agent's own first
  // reported model rather than a previously-saved pick for it. Persisting the
  // full map needs either a scalar-per-agent scheme (unbounded keys) or an
  // ADR-PIPE-008 amendment; neither belongs in this pass.
  { key: "localCli.model", schema: { type: "string" }, defaultValue: "", scopes: SCOPE_BIT.workspace | SCOPE_BIT.user },
  // The reasoning-effort level for the SELECTED agent only, mirroring
  // `localCli.model` above field for field — same scalar shape, same `""`
  // default, and the same "the per-agent map is not persisted as a map"
  // consequence, for exactly the reasons that comment gives. `""` is "no
  // explicit effort", which is what the CLI's own default already means.
  //
  // Only the flag-based runtimes write here (`claude --effort`, codex's
  // `-c model_reasoning_effort=`). A runtime that encodes effort inside its
  // model id (`RuntimeAgentDef.reasoningInModelId`; antigravity) never does:
  // its effort is already part of `localCli.model`, and a second copy here
  // would be a second place for the same choice to disagree with itself.
  { key: "localCli.reasoning", schema: { type: "string" }, defaultValue: "", scopes: SCOPE_BIT.workspace | SCOPE_BIT.user },
];

/**
 * Structural signature matching `features/settings`'s real `ensureSettingDefinitions` export
 * (`@jini-ai/core/settings`, re-exported unchanged by `features/settings/index.ts`). Referenced
 * as a type rather than imported as a value — importing it as a value here is exactly the edge that
 * would close an `[assistant, features/settings]` module cycle once `settings` converts to the
 * standard `registerToolContributor` pattern, since this file already sits inside `assistant/`. Same
 * Option-B-style technique `public-assistant-settings.ts`'s own injected functions use. Reuses
 * `EnsureSettingDefinitionsDeps`/`SettingDefinitionSpec` directly (both stay `import type` — see this
 * file's import line) rather than redeclaring their fields, since those two types carry no runtime
 * edge of their own.
 */
type EnsureSettingDefinitions = typeof import("@jini-ai/core/settings").ensureSettingDefinitions;

export interface EnsureExecutionSettingDefinitionsDeps extends EnsureSettingDefinitionsDeps {
  /** The real `features/settings`'s own `ensureSettingDefinitions` — injected rather than statically
   *  imported; see the `EnsureSettingDefinitions` type's own doc. Wired to the real implementation at
   *  the composition root. */
  ensureSettingDefinitions: EnsureSettingDefinitions;
}

interface EnsureExecutionSettingDefinitionsInput {
  /** The trusted boot-time actor these writes are attributed to (mirrors
   *  `seo/settings.ts`'s/`comments/settings.ts`'s identical convention). */
  systemPrincipalId: UUID;
}

/**
 * Idempotently registers the `core.execution.*` definitions. Safe to call on
 * every boot. The skip-if-registered loop, the `ownerKind: "core"` /
 * `workspaceId: null` namespace-fence handling, and the boot-trust shim all
 * live in `Jini packages/core/src/settings/ensure-definitions.ts` — this module owns only
 * the definition list above.
 *
 * @complexity O(1) — bounded execution and owner-grant definitions, each a skip-if-registered
 * check; one `registerDefinitions` call per namespace at most.
 */
export async function ensureExecutionSettingDefinitions(
  deps: EnsureExecutionSettingDefinitionsDeps,
  input: EnsureExecutionSettingDefinitionsInput
): Promise<void> {
  await deps.ensureSettingDefinitions(deps, {
    namespace: EXECUTION_NAMESPACE,
    definitions: EXECUTION_DEFINITIONS,
    systemPrincipalId: input.systemPrincipalId,
  });
  // Separate namespace: resetting ordinary execution choices must not change this security grant.
  await deps.ensureSettingDefinitions(deps, {
    namespace: ASSISTANT_SUBAGENTS_NAMESPACE,
    definitions: [{ key: ASSISTANT_SUBAGENTS_KEY, schema: { type: "boolean" }, defaultValue: true },
      { key: ASSISTANT_CLI_PERMISSIONS_KEY, schema: { type: "json" }, defaultValue: {}, scopes: SCOPE_BIT.user }],
    systemPrincipalId: input.systemPrincipalId,
  });
  // Default ON: old chats are compacted at boot unless the owner turns this off.
  await deps.ensureSettingDefinitions(deps, {
    namespace: CHAT_HISTORY_COMPACTION_NAMESPACE,
    definitions: [{ key: CHAT_HISTORY_COMPACTION_KEY, schema: { type: "boolean" }, defaultValue: true }],
    systemPrincipalId: input.systemPrincipalId,
  });
  // "Always on" keeps a chat's agent process up between messages. Default ON.
  // "Stop on exit" stops the running reply when the assistant dock closes. Default OFF.
  await deps.ensureSettingDefinitions(deps, {
    namespace: ASSISTANT_LIVE_CHATS_NAMESPACE,
    definitions: [{ key: ASSISTANT_ALWAYS_ON_KEY, schema: { type: "boolean" }, defaultValue: true },
      { key: ASSISTANT_STOP_ON_EXIT_KEY, schema: { type: "boolean" }, defaultValue: false }],
    systemPrincipalId: input.systemPrincipalId,
  });
  await deps.ensureSettingDefinitions(deps, {
    namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE,
    definitions: [{ key: ASSISTANT_PERMANENT_DELETES_KEY, schema: { type: "json" }, defaultValue: { enabled: false, allowedToolIds: [] } },
      { key: "riskAcknowledgment", schema: { type: "json" }, defaultValue: {} }],
    systemPrincipalId: input.systemPrincipalId,
  });
}

export type ByokProviderSettings = Pick<ResolvedProviderCredential, "protocol" | "baseUrl" | "model" | "maxTokens"> & { providerId?: string | null };

type ExecutionPreferenceInput = {
  deps: { settingsRepo: SettingsRepoPort; getEffective: typeof getEffective; settingsUiTabsReady: Promise<void>; workspaceId: string };
  principalId: string;
};

async function readExecutionPreference({ deps, principalId, key }: ExecutionPreferenceInput & { key: ExecutionSettingKey }) {
  return deps.getEffective({ deps: { repo: deps.settingsRepo }, namespace: EXECUTION_NAMESPACE, key,
    scopeContext: { workspaceId: deps.workspaceId, principalId },
  });
}

function providerProtocol(value: unknown): ByokProviderSettings["protocol"] {
  return BYOK_PROTOCOLS.find(protocol => protocol === value) ?? BYOK_PROTOCOLS[0];
}

/** An absent preference reads as the built-in engine, including sites whose ledger predates it. */
export async function readByokHarness(required: ExecutionPreferenceInput, _optional = {}) {
  return orFallback({ work: async () => {
    await required.deps.settingsUiTabsReady;
    const selected = await readExecutionPreference({ ...required, key: BYOK_HARNESS_KEY });
    return selected?.sourceLayer === "user" && selected.value === LOCAL_BYOK_HARNESS ? LOCAL_BYOK_HARNESS : BUILTIN_BYOK_HARNESS;
  }, fallback: BUILTIN_BYOK_HARNESS, step: "Read assistant execution engine" });
}

/** The selected engine uses the current settings and the personal key bound to that endpoint. */
export async function readByokProviderSettings(required: ExecutionPreferenceInput, _optional = {}): Promise<ByokProviderSettings> {
  const keys = ["byok.protocol", "byok.baseUrl", "byok.model", "byok.maxTokens", "byok.providerId"] as const;
  const [protocol, baseUrl, model, maxTokens, providerId] = await Promise.all(keys.map(async key => (await readExecutionPreference({ ...required, key }))?.value));
  return { protocol: providerProtocol(protocol), model: typeof model === "string" ? model : "",
    ...(typeof baseUrl === "string" && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
    ...(providerId === null || typeof providerId === "string" ? { providerId } : {}),
    ...(typeof maxTokens === "number" && maxTokens > 0 ? { maxTokens } : {}),
  };
}
