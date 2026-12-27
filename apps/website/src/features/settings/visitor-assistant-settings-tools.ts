import { ToolInputError, refuseUnexpectedKeys, requireInputRecord, type ToolRegistration } from "@jini-ai/core";
import { getEffective, SettingsRevisionConflictError, ValueValidationFailedError } from "@jini-ai/core/settings";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { ADMIN_ASSISTANT_PERMISSION, getPublicAssistantSettings, setPublicAssistantSettings } from "./public-assistant-settings.js";
import { set } from "./settings-write-policies.js";
import type { SettingsToolDeps } from "./tool-registrations.js";

const namespace = "site.assistant";
type VisitorKey = "public_enabled" | "widget";
const stale = "The visitor assistant setting changed. Read site.assistant again and use the current workspace and revision.";

async function layer({ deps, key }: { deps: SettingsToolDeps; key: VisitorKey }) {
  const { workspaceId, settingsRepo } = deps;
  const definition = await settingsRepo.findActiveDefinition({ workspaceId, namespace, key });
  if (!definition) throw new ToolInputError({ message: "Visitor assistant settings are not ready. Reopen AI Assistant and try again." });
  return settingsRepo.getWorkspaceValue({ workspaceId, settingId: definition.settingId });
}

/** Read revisions first. A concurrent edit can make the answer stale but can never
 * pair an old value with a newer revision that would authorize overwriting it. */
async function readVisitor({ deps }: { deps: SettingsToolDeps }) {
  const { workspaceId, settingsRepo } = deps;
  const [enabled, widget] = await Promise.all([layer({ deps, key: "public_enabled" }), layer({ deps, key: "widget" })]);
  const settings = await getPublicAssistantSettings({ settingsRepo, getEffective }, { workspaceId });
  return { workspaceId, ...settings, revisions: { public_enabled: enabled?.seq ?? 0, widget: widget?.seq ?? 0 } };
}

async function writeVisitor({ deps, input, key, callerPrincipalId, signal }: {
  deps: SettingsToolDeps; input: Record<string, unknown>; key: VisitorKey; callerPrincipalId: string; signal: AbortSignal;
}) {
  refuseUnexpectedKeys({ input, allowed: ["namespace", "key", "scope", "value", "workspaceId", "expectedRevisionSeq"] });
  const { workspaceId, settingsRepo } = deps;
  const { value } = input;
  const expectedRevisionSeq = expectedWorkspaceRevision({ input, workspaceId });
  const patch = visitorPatch({ key, value });
  const current = await layer({ deps, key });
  if ((current?.seq ?? 0) !== expectedRevisionSeq) throw new ToolInputError({ message: stale });
  let revisionSeq = expectedRevisionSeq;
  await setPublicAssistantSettings({
    settingsRepo, getEffective, clock: deps.clock, ids: deps.idGen, authorize: deps.authorize, principals: deps.principalRepo,
    set: async required => {
      signal.throwIfAborted();
      const result = await (deps.set ?? set)(required, { expectedRevisionSeq });
      revisionSeq = result.revisionSeq;
      return result;
    },
  }, { workspaceId, callerPrincipalId, patch });
  const previous = visitorValue({ value: current?.state === "set" ? current.valueJson : null });
  return { key: namespace + "." + key, scope: "workspace", previous, value, revisionSeq };
}

/** The revision a write expects, refusing a call for another workspace or a non-workspace scope as stale. */
function expectedWorkspaceRevision({ input, workspaceId }: { input: Record<string, unknown>; workspaceId: string }): number {
  const { expectedRevisionSeq } = input;
  if (input.workspaceId !== workspaceId || typeof expectedRevisionSeq !== "number" || (input.scope ?? "workspace") !== "workspace") {
    throw new ToolInputError({ message: stale });
  }
  return expectedRevisionSeq;
}

function visitorPatch({ key, value }: { key: VisitorKey; value: unknown }) {
  const patch = key === "public_enabled" && typeof value === "boolean" ? { publicEnabled: value }
    : key === "widget" && (value === "react" || value === "vanilla") ? { widget: value } as const : null;
  if (!patch) throw new ToolInputError({ message: "Use true or false for public_enabled, or react or vanilla for widget." });
  return patch;
}

function visitorValue({ value }: { value: unknown }): boolean | "react" | "vanilla" | null {
  return typeof value === "boolean" || value === "react" || value === "vanilla" ? value : null;
}

/** Callers see input refusals as-is; everything else becomes one recoverable sentence. */
function visitorSettingsError({ error, key, input, signal }: { error: unknown; key: unknown; input: Record<string, unknown>; signal: AbortSignal }): unknown {
  signal.throwIfAborted();
  if (error instanceof ToolInputError) return error;
  if (error instanceof SettingsRevisionConflictError) return new ToolInputError({ message: stale }, { cause: error });
  if (error instanceof ValueValidationFailedError && key === "public_enabled" && input.value === true) {
    return new ToolInputError({ message: "Save a usable provider key and a model in AI Assistant before enabling the public assistant." }, { cause: error });
  }
  return new ToolInputError({ message: "Could not access visitor settings. Check the AI Assistant panel and your permissions." }, { cause: error });
}

function isVisitorKey(key: unknown): key is VisitorKey {
  return key === "public_enabled" || key === "widget";
}

/** The site.assistant branch of the settings read or write tool; any other namespace falls through. */
function visitorSettingsHandler({ registration, deps, read }: { registration: ToolRegistration; deps: SettingsToolDeps; read: boolean }): ToolRegistration["handler"] {
  return async (ctx, options) => {
    const input = requireInputRecord({ input: ctx.input });
    const { key } = input;
    if (input.namespace !== namespace || (!read && !isVisitorKey(key))) return registration.handler(ctx, options);
    try {
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
        principalId: ctx.principal.id, permission: ADMIN_ASSISTANT_PERMISSION }, { entityType: "setting-value" });
      await (deps.assistantSettingsReady ?? deps.settingsReady);
      if (read) {
        refuseUnexpectedKeys({ input, allowed: ["namespace"] });
        return await readVisitor({ deps });
      }
      if (isVisitorKey(key)) return await writeVisitor({ deps, input, key, callerPrincipalId: ctx.principal.id, signal: ctx.signal });
    } catch (error) {
      throw visitorSettingsError({ error, key, input, signal: ctx.signal });
    }
  };
}

/** Bind the two visitor controls to the same permission and readiness policy as /assistant/settings. */
export function withVisitorAssistantSettings({ registration, deps }: { registration: ToolRegistration; deps: SettingsToolDeps }, _optional = {}): ToolRegistration {
  const { descriptor } = registration;
  const read = descriptor.id === "settings_get_effective";
  if (!read && descriptor.id !== "settings_set_value") return registration;
  const schema = descriptor.inputSchema as { properties: Record<string, unknown> };
  const description = descriptor.description + (read
    ? " Use namespace site.assistant for visitor assistant availability, widget, workspaceId and per-key revisions."
    : " For site.assistant, first read settings_get_effective. Pass its workspaceId and the key's expectedRevisionSeq from revisions. Set public_enabled (boolean) or widget (react or vanilla).");
  const inputSchema = read ? schema : { ...schema, properties: { ...schema.properties,
    workspaceId: { type: "string" }, expectedRevisionSeq: { type: "integer", minimum: 0 },
  } };
  return { ...registration, descriptor: { ...descriptor, description, inputSchema }, handler: visitorSettingsHandler({ registration, deps, read }) };
}
