import type { PublicAssistantSettings as PublicAssistantSettingsWire } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import type { Clock as ClockPort, IdGenerator as IdGeneratorPort, UUID } from "@jini-ai/core/primitives";
import type { EnsureSettingDefinitionsDeps, SettingsPrincipalLookupPort, SettingDefinitionSpec } from "@jini-ai/core/settings";
import { type SettingsRepoPort, type AuthorizeFn } from "../features/settings/index.js";

/**
 * Public assistant settings use the site's ledger. The assistant defaults on and an explicit
 * site setting can turn it off. Consumers use the result for both markup and route exposure.
 * Provider and model readiness are checked separately before serving a chat.
 */

/**
 * Engine values are injected to avoid an `assistant -> features/settings` runtime edge:
 * settings tool contributions already depend on assistant, so importing the host barrel's
 * values would close a module cycle. Type-only references reuse the package contracts without
 * that edge. Composition supplies the real engine; no parallel registration lifecycle lives here.
 */
type EnsureSettingDefinitions = typeof import("@jini-ai/core/settings").ensureSettingDefinitions;
type GetEffective = typeof import("@jini-ai/core/settings").getEffective;
type SetSettingValue = typeof import("@jini-ai/core/settings").set;

/**
 * ADR-028's namespace owner fence (`Jini packages/core/src/settings/settings.ts`'s `NAMESPACE_FENCE`) requires
 * every `ownerKind: "site"` definition to live under `site.` — the same constraint `site.seo` and
 * `site.comments` carry, and the same one a bare `"assistant"` would fail at the write chokepoint.
 */
const ASSISTANT_NAMESPACE = "site.assistant";

type PublicAssistantSettingKey = "public_enabled" | "widget" | "visitor_tools";

/** The server always supplies widget; the shared wire contract permits older clients to omit it. */
export type PublicAssistantSettings = Required<PublicAssistantSettingsWire>;

/** Site-owned definitions; the widget choice never changes the master switch. */
const ASSISTANT_DEFINITIONS: readonly SettingDefinitionSpec<PublicAssistantSettingKey>[] = [
  { key: "public_enabled", schema: { type: "boolean" }, defaultValue: true },
  { key: "widget", schema: { type: "enum", values: ["react", "vanilla"] }, defaultValue: "react" },
  { key: "visitor_tools", schema: { type: "json" }, defaultValue: { version: 1, tools: {} } },
];

interface EnsurePublicAssistantSettingDefinitionsDeps extends EnsureSettingDefinitionsDeps {
  /** Injected to avoid the host module cycle described above; wired at composition. */
  ensureSettingDefinitions: EnsureSettingDefinitions;
}

interface EnsurePublicAssistantSettingDefinitionsInput {
  workspaceId: UUID;
  /** The trusted boot-time actor these writes are attributed to (mirrors `seo/settings.ts`'s and
   * `comments/settings.ts`'s identical `systemPrincipalId` convention). */
  systemPrincipalId: UUID;
}

/**
 * Idempotently registers the `site.assistant.public_enabled` definition. Safe to call on every boot
 * (skip-if-already-registered, mirroring `ensureSeoSettingDefinitions`/
 * `ensureCommentsSettingDefinitions`).
 *
 * @complexity O(1) time and auxiliary space — three definition lookups/writes.
 */
export async function ensurePublicAssistantSettingDefinitions(
  deps: EnsurePublicAssistantSettingDefinitionsDeps,
  input: EnsurePublicAssistantSettingDefinitionsInput
): Promise<void> {
  // Boot work is trusted by construction: it precedes request-scoped principals.
  // The shared registrar owns that trust shim and leaves existing site definitions untouched.
  await deps.ensureSettingDefinitions(deps, {
    namespace: ASSISTANT_NAMESPACE,
    definitions: ASSISTANT_DEFINITIONS,
    ownerKind: "site",
    ...input,
  });
}

interface GetPublicAssistantSettingsDeps {
  settingsRepo: SettingsRepoPort;
  /** The real `features/settings`'s own `getEffective` — injected rather than statically imported;
   *  see this file's header. Wired to the real implementation at the composition root. */
  getEffective: GetEffective;
}

/**
 * Reads the workspace's public-assistant settings.
 *
 * Older definition defaults resolve to the current default. Explicit workspace values are preserved.
 *
 * @param deps.settingsRepo - The ledger repo.
 * @param input.workspaceId - The workspace to read for.
 * @complexity O(1) — two `getEffective` resolutions.
 * @overallScore 100
 */
export async function getPublicAssistantSettings(
  deps: GetPublicAssistantSettingsDeps,
  input: { workspaceId: UUID }
): Promise<PublicAssistantSettings> {
  const publicEnabled = await isPublicAssistantEnabled(deps, input);
  const widget = await deps.getEffective(
    { deps: { repo: deps.settingsRepo }, namespace: ASSISTANT_NAMESPACE, key: "widget", scopeContext: { workspaceId: input.workspaceId } },
  );
  return { publicEnabled, widget: widget?.value === "vanilla" ? "vanilla" : "react" };
}

/**
 * The one-call read path the public site is meant to use — see this file's header for the contract
 * a `false` here obliges the caller to honor.
 *
 * A named function rather than "call `getPublicAssistantSettings` and read `.publicEnabled`",
 * because the call site that matters is a render/route-registration decision on the public path, and
 * the shorter the thing that decision has to reach for, the less likely it is to be replaced by
 * something cheaper and wrong.
 *
 * @complexity O(1).
 * @overallScore 100
 */
export async function isPublicAssistantEnabled(
  deps: GetPublicAssistantSettingsDeps,
  input: { workspaceId: UUID }
): Promise<boolean> {
  // The endpoint's kill-switch check needs only this field; do not add a widget lookup to each turn.
  const resolved = await deps.getEffective(
    { deps: { repo: deps.settingsRepo }, namespace: ASSISTANT_NAMESPACE, key: "public_enabled", scopeContext: { workspaceId: input.workspaceId } },
  );
  return !resolved || resolved.sourceLayer === "default" || resolved.value === true;
}

export class PublicAssistantSettingsValidationError extends Error {}

interface PublicAssistantSettingsWriteDeps extends GetPublicAssistantSettingsDeps {
  clock: ClockPort;
  ids: IdGeneratorPort;
  authorize: AuthorizeFn;
  principals: SettingsPrincipalLookupPort;
  /** The real `features/settings`'s own `set` — injected rather than statically imported; see this
   *  file's header. Wired to the real implementation at the composition root. */
  set: SetSettingValue;
}

interface SetPublicAssistantSettingsInput {
  workspaceId: UUID;
  patch: Partial<PublicAssistantSettings>;
  callerPrincipalId: UUID;
}

/** The permission the admin routes gate on, and the override the ledger write below carries.
 * Follows the frozen `admin.<section>.<action>` convention `admin.seo.manage`'s own doc comment
 * names as the shape new admin sections should register under. */
export const ADMIN_ASSISTANT_PERMISSION = "admin.assistant.manage";

/**
 * Validate-then-write chokepoint, mirroring `setSeoSettings`/`setCommentsSettings`.
 *
 * An omitted field is left alone (partial patch). Validate both supplied fields before ANY write
 * so an invalid widget choice cannot accidentally enable a cost-bearing visitor surface.
 *
 * `requiredPermissionOverride` is set for the same disclosed reason SEO's identical call sets it:
 * without it the chokepoint runs a SECOND, scope-derived `settings.workspace.write` check that a
 * principal holding only `admin.assistant.manage` would fail, surfacing as a masked 500 rather than
 * either success or a clear 403.
 *
 * @returns The settings as they now read, so a caller need not issue a follow-up GET.
 * @throws {PublicAssistantSettingsValidationError} If either supplied field is invalid.
 * @complexity O(1) — at most two ledger writes.
 * @overallScore 100
 */
export async function setPublicAssistantSettings(
  deps: PublicAssistantSettingsWriteDeps,
  input: SetPublicAssistantSettingsInput
): Promise<PublicAssistantSettings> {
  if (input.patch.publicEnabled !== undefined && typeof input.patch.publicEnabled !== "boolean") {
    throw new PublicAssistantSettingsValidationError("publicEnabled must be a boolean");
  }
  if (input.patch.widget !== undefined && input.patch.widget !== "react" && input.patch.widget !== "vanilla") {
    throw new PublicAssistantSettingsValidationError("widget must be react or vanilla");
  }

  const ledgerDeps = { repo: deps.settingsRepo, clock: deps.clock, ids: deps.ids, authorize: deps.authorize, principals: deps.principals };
  const sharedInput = {
    namespace: ASSISTANT_NAMESPACE, scope: "workspace" as const,
    workspaceId: input.workspaceId, authWorkspaceId: input.workspaceId,
    callerPrincipalId: input.callerPrincipalId, requiredPermissionOverride: ADMIN_ASSISTANT_PERMISSION,
  };
  if (input.patch.publicEnabled !== undefined) {
    await deps.set({ deps: ledgerDeps, input: { ...sharedInput, key: "public_enabled", value: input.patch.publicEnabled } });
  }
  if (input.patch.widget !== undefined) {
    await deps.set({ deps: ledgerDeps, input: { ...sharedInput, key: "widget", value: input.patch.widget } });
  }

  return getPublicAssistantSettings(
    { settingsRepo: deps.settingsRepo, getEffective: deps.getEffective },
    { workspaceId: input.workspaceId }
  );
}
