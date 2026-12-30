import { DISPOSABLE_RETENTION, parseDisposableRetentionDays } from "@tovu/contracts/disposable-retention";
import type { JsonValue } from "@jini-ai/core/primitives";
import { BYOK_HARNESS_KEY, EXECUTION_NAMESPACE } from "#src/contracts/headless/index";
import { ForbiddenError, ValueValidationFailedError, resolveDefinitionRaw, type ClearValueRequired, type SetValueRequired } from "@jini-ai/core/settings";
import {
  clear as clearWithPolicies, dedicatedSettingsWriters, refuseDedicatedSettingClear as refuseClearWithPolicies,
  refuseDedicatedSettingReset as refuseResetWithPolicies, set as setWithPolicies,
  type SiteSettingsSetFn, type SiteSettingsWritePolicies,
} from "@jini-ai/cms/settings/site/site-title-write";
import { MAIL_PROVIDER_NAMESPACE, MAIL_TEST_MODE_KEY, parseMailTestMode } from "@jini-ai/cms/settings/site/mail-provider";

import type { VisitorToolsHostContract } from "@jini-ai/cms/settings/site/visitor-tools-contract";

import {
  parseVisitorToolPolicy, resolveVisitorToolChoice, visitorToolsObject, VisitorToolPolicyValidationError, VISITOR_TOOL_CALLS_PER_TURN,
  VISITOR_TOOL_DEFAULT_LIMITS, VISITOR_TOOLS_PERMISSION, VISITOR_TOOLS_SETTING, VISITOR_TOOLS_WRITE_REASON,
} from "../../contracts/site-assistant/visitor-tools.js";

/**
 * @file This host's settings write policy, bound once into the package chokepoint
 * (`@jini-ai/cms/settings/site/site-title-write`): the visitor-tools dedicated writer and its
 * stored-policy validation stay host contracts. Host writes use the bound `set`/`clear`; the admin
 * reset runs its dedicated-setting refusal before the CMS service, so every live write path
 * applies this policy.
 */

/** A dedicated permission cannot authorize a personal/global policy or invalid stored JSON. */
function validateVisitorToolsWrite({ required }: { required: SetValueRequired }, _options = {}): SetValueRequired {
  if (required.input.scope !== "workspace") throw new ForbiddenError(VISITOR_TOOLS_WRITE_REASON);
  try {
    const policy = parseVisitorToolPolicy({ value: required.input.value });
    return { ...required, input: { ...required.input, value: policy as unknown as JsonValue } };
  } catch (error) {
    if (error instanceof VisitorToolPolicyValidationError) {
      throw new ValueValidationFailedError(error.message);
    }
    throw error;
  }
}

/** This host's visitor-tools policy contract, bound once for the package's visitor-tools management
 * (`@jini-ai/cms/settings/site/visitor-tools-*`): the parser, its error, coordinates and limits stay host contracts. */
export const VISITOR_TOOLS_HOST: VisitorToolsHostContract = {
  setting: VISITOR_TOOLS_SETTING, permission: VISITOR_TOOLS_PERMISSION,
  defaultLimits: VISITOR_TOOL_DEFAULT_LIMITS, callsPerTurn: VISITOR_TOOL_CALLS_PER_TURN,
  ValidationError: VisitorToolPolicyValidationError, object: visitorToolsObject,
  parsePolicy: parseVisitorToolPolicy, resolveChoice: resolveVisitorToolChoice, resolveDefinitionRaw,
};

/** The host's dedicated writers, passed on every chokepoint call and to the writers that wrap it. */
export const SETTINGS_WRITE_POLICIES: SiteSettingsWritePolicies = {
  dedicatedWriters: [
    { ...VISITOR_TOOLS_SETTING, permissionOverride: VISITOR_TOOLS_PERMISSION, reason: VISITOR_TOOLS_WRITE_REASON, normalize: validateVisitorToolsWrite },
  ],
};

/** Every generic path's refused coordinates: the package's comments provider, then this host's. */
export const DEDICATED_SETTINGS_WRITERS = dedicatedSettingsWriters({ writePolicies: SETTINGS_WRITE_POLICIES });

/** Only the person selecting where their API turn runs can address this setting. */
async function requirePersonalHarnessTarget({ deps, input }: ClearValueRequired): Promise<void> {
  const { namespace, key, scope, workspaceId, principalId, callerPrincipalId } = input;
  if (scope !== "user" || principalId === undefined || principalId === callerPrincipalId) return;
  const def = await resolveDefinitionRaw({ repo: deps.repo }, { namespace, key, workspaceId: workspaceId ?? null });
  if (def?.namespace === EXECUTION_NAMESPACE && def.key === BYOK_HARNESS_KEY) {
    throw new ForbiddenError("Choose the API execution engine for your own account.");
  }
}

/** The package chokepoint `set` with this host's write policy bound. @complexity As the package `set`. */
export const set: SiteSettingsSetFn = async (required, optional = {}) => {
  await requirePersonalHarnessTarget(required);
  const { namespace, key, value } = required.input;
  if (namespace === DISPOSABLE_RETENTION.namespace && key === DISPOSABLE_RETENTION.key && parseDisposableRetentionDays({ value }) === undefined) {
    throw new ValueValidationFailedError("Enter a whole number of days, or 0 to turn off automatic cleanup.");
  }
  // An unrecognised shape reads back as "off", which would silently send real mail.
  if (namespace === MAIL_PROVIDER_NAMESPACE && key === MAIL_TEST_MODE_KEY && parseMailTestMode({ value }).mode !== (value as { mode?: unknown } | null)?.mode) {
    throw new ValueValidationFailedError('Mail test mode is {"mode":"off"}, {"mode":"capture"} or {"mode":"redirect","to":"an email address"}.');
  }
  return setWithPolicies({ ...required, writePolicies: SETTINGS_WRITE_POLICIES }, optional);
};

/** The guarded `clear` with this host's write policy bound. @complexity As the package `clear`. */
export async function clear(required: ClearValueRequired, _optional = {}): Promise<{ revisionSeq: number }> {
  await requirePersonalHarnessTarget(required);
  return clearWithPolicies({ ...required, writePolicies: SETTINGS_WRITE_POLICIES });
}

/** Refuse a generic clear of any dedicated writer's setting. @complexity One bounded alias resolution. */
export function refuseDedicatedSettingClear(required: Omit<Parameters<typeof refuseClearWithPolicies>[0], "writePolicies">, _optional = {}): Promise<void> {
  return refuseClearWithPolicies({ ...required, writePolicies: SETTINGS_WRITE_POLICIES });
}

/** Refuse a namespace reset that would clear a dedicated writer's key. @complexity O(d) definitions. */
export function refuseDedicatedSettingReset(required: Omit<Parameters<typeof refuseResetWithPolicies>[0], "writePolicies">, _optional = {}): Promise<void> {
  return refuseResetWithPolicies({ ...required, writePolicies: SETTINGS_WRITE_POLICIES });
}
