/**
 * @file Public surface (barrel) for `settings` — re-exported from `@jini-ai/core/settings`.
 *
 * Jini owns definitions, values and the revision ledger. SQLite adapters bind the site's schema;
 * `legacy settings migration` handles this host's legacy `presentation_settings` data. Those stay host-owned,
 * as do the title write policy and active-principal lookup below.
 * This barrel omits SQLite so consumers cannot accidentally depend on the host's persistence choice.
 */
import type { PrincipalRepoPort } from "@jini-ai/core/contracts/site/user-management";
import type { SettingsPrincipalLookupPort } from "@jini-ai/core/settings";

/** Bind Tovu's membership/status policy to the CMS lookup port.
 * Missing, disabled and foreign-workspace records never become settings targets (REQ-13/INV-09).
 * @complexity O(1) beyond one repository lookup; no writes or authorization effects.
 */
export function createSettingsPrincipalLookup(required: { repo: PrincipalRepoPort }): SettingsPrincipalLookupPort {
  return {
    findActiveById: async ({ workspaceId, id }) => {
      const principal = await required.repo.findById({ workspaceId, id });
      return principal?.status === "active" && principal.workspaceId === workspaceId && principal.id === id
        ? { id: principal.id }
        : null;
    },
  };
}

export {
  SCOPE_BIT,
  type SettingValueSchema,
  type SettingDefinitionRecord,
  type SettingValueRecord,
  type SettingRevisionRecord,
} from "@jini-ai/core/settings";

export {
  ValueValidationFailedError,
  DefinitionNotFoundError,
  ForbiddenError,
} from "@jini-ai/core/settings";

export type { SettingsRepoPort } from "@jini-ai/core/settings";

export { InMemorySettingsRepo } from "@jini-ai/core/settings";

export {
  resolveDefinitionRaw,
  type ResolvedSetting,
  getEffective,
} from "@jini-ai/core/settings";

export {
  type AuthorizeFn,
  type SettingsWriteServiceDeps,
  type SetValueRequired,
} from "@jini-ai/core/settings";

// Not the package's `set`: the same function behind this host's SPEC-050 REQ-08 site-title bounds.
// Not the package's `clear` either: neither may restore the comments provider's default behind its card.
export { set, clear } from "./settings-write-policies.js";

export {
  collectChangedNamespaces,
} from "@jini-ai/core/settings";

export {
  type SettingDefinitionSpec,
  type EnsureSettingDefinitionsDeps,
  ensureSettingDefinitions,
} from "@jini-ai/core/settings";

export {
  INSTRUCTIONS_NAMESPACE,
} from "@jini-ai/core/settings";


export {
  AGENT_WRITABLE_PREFERENCE_IDS,
} from "@jini-ai/core/settings";

export { getSettingsAgentToolCatalog } from "@jini-ai/core/settings";
export type { AgentToolDefinition } from "@jini-ai/core";
