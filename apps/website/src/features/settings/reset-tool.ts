/**
 * @file The assistant's `settings_reset`: remove every saved value in one settings group, the
 * same write the admin's `POST /settings/reset` makes. A person approves a card naming each
 * setting that loses its saved value, and only those named settings are cleared.
 *
 * Settings never hold credentials (the ledger refuses `secret:true` definitions), so a reset
 * cannot discard a key or token.
 */
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString,
  requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolExecutionContext, type ToolRegistration,
} from "@jini-ai/core";
import {
  findAgentWriteRule, resetNamespace, SCOPE_BIT,
  type AgentSettingWriteRule, type SettingDefinitionRecord, type SettingsToolDeps,
} from "@jini-ai/core/settings";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import { settingsResetMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";
import { plainSettingGroupName, plainSettingName } from "./plain-setting-names.js";

const RESET = "settings_reset";
type ResetScope = "workspace" | "user";

export const settingsResetCatalog: readonly AgentToolDefinition[] = [
  { name: RESET, sideEffects: "mutates-durable-state", authorization: { permission: "settings.reset.workspace" },
    description: "Remove every saved value in one settings namespace, so each setting goes back to its inherited or default value. " +
      "Arguments: namespace, scope ('workspace', the default, or 'user' for your own values). A human confirms a card naming each setting. " +
      "To reset a single setting use settings_clear_value.",
    inputExample: { namespace: "core.language", scope: "workspace" },
    inputSchema: { type: "object", additionalProperties: false, required: ["namespace"], properties: {
      namespace: { type: "string", minLength: 1, maxLength: 200 }, scope: { type: "string", enum: ["workspace", "user"] },
    } } },
];
export const settingsResetRisk: DerivedRiskByToolId = new Map([[RESET, "mutates-durable-state"]]);

interface Target { namespace: string; scope: ResetScope }
interface Saved { definition: SettingDefinitionRecord; seq: number }

function parseTarget({ ctx }: { ctx: ToolExecutionContext }): Target {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeys({ input, allowed: ["namespace", "scope"] });
  const scope = input.scope ?? "workspace";
  if (scope !== "workspace" && scope !== "user") throw new ToolInputError({ message: `${RESET}: scope must be 'workspace' or 'user'. Nothing was changed.` });
  return { namespace: requireString({ input, key: "namespace" }), scope };
}

/** Platform definitions and this site's own both count; the site's own wins for a shared key. */
async function definitionsIn({ deps, target }: { deps: SettingsToolDeps; target: Target }): Promise<SettingDefinitionRecord[]> {
  const all = [
    ...await deps.settingsRepo.listActiveDefinitions({ workspaceId: null }),
    ...await deps.settingsRepo.listActiveDefinitions({ workspaceId: deps.workspaceId }),
  ].filter(item => item.namespace === target.namespace && item.status === "active" && (item.scopes & SCOPE_BIT[target.scope]) !== 0);
  return [...new Map(all.map(item => [item.key, item])).values()];
}

async function savedValues({ deps, target, principalId }: { deps: SettingsToolDeps; target: Target; principalId: string }): Promise<Saved[]> {
  const saved: Saved[] = [];
  for (const definition of await definitionsIn({ deps, target })) {
    const base = { workspaceId: deps.workspaceId, settingId: definition.settingId };
    const value = target.scope === "user"
      ? await deps.settingsRepo.getUserValue({ ...base, principalId })
      : await deps.settingsRepo.getWorkspaceValue(base);
    if (value?.state === "set") saved.push({ definition, seq: value.seq });
  }
  return saved.sort((a, b) => a.definition.key.localeCompare(b.definition.key));
}

/** A reset must not clear a key that `settings_clear_value` refuses to clear. */
function refuseProtected({ saved, denied }: { saved: Saved[]; denied: readonly AgentSettingWriteRule[] }): void {
  for (const { definition } of saved) {
    const rule = findAgentWriteRule({ rules: denied, target: definition });
    if (rule) throw new ToolInputError({ message: `${RESET}: '${definition.namespace}.${definition.key}' can't be changed by the assistant: ${rule.reason.replace(/\.$/, "")}. Nothing was changed. Reset other settings one at a time with settings_clear_value.` });
  }
}

const signature = ({ saved }: { saved: Saved[] }) => saved.map(item => `${item.definition.key}:${item.seq}`).join("|");

export function buildSettingsResetRegistrations(
  { deps, surfaces, denied }: { deps: SettingsToolDeps; surfaces: AssistantSurfaceDeps; denied: readonly AgentSettingWriteRule[] },
  _optional = {},
): ToolRegistration[] {
  /** Permission is checked before anything is read, and again after the card closes. */
  const readSaved = async ({ ctx, target }: { ctx: ToolExecutionContext; target: Target }) => {
    await Promise.all([deps.settingsReady, deps.settingsUiTabsReady]);
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: `settings.reset.${target.scope}` }, { entityType: "setting-namespace" });
    const saved = await savedValues({ deps, target, principalId: ctx.principal.id });
    refuseProtected({ saved, denied });
    return saved;
  };
  const reset = approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const target = parseTarget({ ctx });
      return { target, saved: await readSaved({ ctx, target }) };
    },
    describe: ({ prepared }) => ({ toolId: RESET, errorCode: "SETTINGS_RESET", title: "Reset these settings?",
      details: [
        { label: "Settings group", value: plainSettingGroupName(prepared.target) },
        { label: "Scope", value: prepared.target.scope === "user" ? "Your own values" : "This site" },
        { label: "Lose their saved value", value: prepared.saved.map(item => plainSettingName(item.definition)).join(", ") },
      ],
      warning: "Each listed setting goes back to its inherited or default value.",
      danger: true, confirmLabel: "Reset settings",
    }),
    run: async ({ ctx, prepared: { target, saved } }) => {
      if (saved.length === 0) return { reset: false, message: `No saved values in '${target.namespace}' at ${target.scope} scope, so nothing was changed.` };
      const current = await readSaved({ ctx, target });
      if (signature({ saved: current }) !== signature({ saved })) {
        throw new ToolInputError({ message: `${RESET}: these settings changed while the confirmation card was open. Nothing was changed. Call it again for a new card.` });
      }
      ctx.signal.throwIfAborted();
      const keys = saved.map(item => item.definition.key);
      const result = await resetNamespace({
        deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, authorize: deps.authorize, principals: deps.principalRepo },
        input: { namespace: target.namespace, scope: target.scope, workspaceId: deps.workspaceId, callerPrincipalId: ctx.principal.id, authWorkspaceId: deps.workspaceId },
        keysInNamespace: keys,
      });
      return { reset: true, namespace: target.namespace, scope: target.scope, clearedKeys: keys, clearedCount: result.clearedCount };
    },
  }, { flag: "reset", ask: ({ prepared }) => prepared.saved.length > 0 });
  return buildDomainRegistrations({
    domain: "settings", catalogModule: "features/settings/reset-tool.ts", metadata: settingsResetMetadata,
    catalog: indexCatalogById({ catalog: settingsResetCatalog }), derivedRisk: settingsResetRisk,
    handlers: { [RESET]: reset },
  });
}
