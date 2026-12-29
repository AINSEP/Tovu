import { isProviderSettingRequired } from "@jini-ai/plugins/host";
import { PROVIDER_SETTINGS_CONFLICT, providerSettingsRevision } from "@jini-ai/cms/admin-http/routes/plugins/provider-settings";
import { type PluginProviderSettingField } from "@jini-ai/core/contracts/plugin-sdk";
import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";

import { ProviderConfigUnreadableError, ProviderStoreUnavailableError } from "./provider-config-source.js";
import type { ProviderConfigSource } from "@jini-ai/core/contracts/site/composition-provider-config-source";
import type { ProviderKeyUsage } from "@jini-ai/core/contracts/site/plugins-host";
import { providerInputOf } from "./provider-plugins.js";
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';

/**
 * @file The one save rule for a provider plugin's settings (2026-10-25), shared by the admin settings
 * card (`@jini-ai/cms/admin-http/routes/plugins/provider-settings`, mounted in `modules/plugins.ts`) and the assistant's key card (a `provider-settings`
 * credential card an agent plugin declares, `features/custom-credentials/provider-settings-card.ts`).
 * Same declared fields, same validation, same secret re-entry rule, same `ProviderConfigSource`
 * (site first, then attached project rows), so a key saved from chat and one saved from Settings are the same row.
 */

type SavedConfig = { settings: Readonly<Record<string, string>>; secrets: Readonly<Record<string, string>> };
export type ProviderSettingsRefusal = { code: string; error: string };
type SavedProviderSettings = { saved: true; configured: boolean; appliesAt: "now" | "restart" | "failed"; message?: string } & ProviderKeyUsage;
type NextConfig = { config: SavedConfig } | { refusal: ProviderSettingsRefusal };

const INVALID = { refusal: { code: "PROVIDER_SETTINGS_INVALID", error: "values must map declared setting names to text" } };

/** The plugin's declared settings fields (all its providers, first declaration of a name wins).
 *  Undefined when the plugin is not discovered or declares none. @complexity O(p + f). */
export function declaredProviderSettingFields({ records, pluginId }: { records: readonly PluginDiscoveryRecord[]; pluginId: string }): PluginProviderSettingField[] | undefined {
  const record = records.find((candidate) => candidate.id === pluginId);
  const fields = new Map<string, PluginProviderSettingField>();
  for (const provider of record?.manifest?.contributes?.providers ?? []) for (const field of provider.settings ?? []) if (!fields.has(field.name)) fields.set(field.name, field);
  return fields.size === 0 ? undefined : [...fields.values()];
}

/** `values` as `[declared name, text]` pairs; undefined when malformed or naming an undeclared field. */
function requestValues({ values, fields }: { values: unknown; fields: ReadonlyMap<string, PluginProviderSettingField> }): [string, string][] | undefined {
  if (!values || typeof values !== "object" || Array.isArray(values)) return undefined;
  const entries = Object.entries(values as Record<string, unknown>);
  return entries.every(([name, value]) => fields.has(name) && typeof value === "string") ? (entries as [string, string][]) : undefined;
}

/** Labels of the fields `pick` selects, joined for a message. */
const labelsOf = ({ fields, pick }: { fields: readonly PluginProviderSettingField[]; pick: (field: PluginProviderSettingField) => boolean }, _optional = {}) =>
  fields.filter(pick).map((field) => field.label).join(", ");

/**
 * Submitted values → the next saved config. A blank secret keeps the saved one, but only while every
 * public field is unchanged: an endpoint or host decides where the secret is sent, so changing one
 * with a kept secret would let an admin redirect a key they never saw to their own server. Then the
 * kept secrets must be entered again, and the save is refused with a message naming them.
 */
export function nextProviderConfig({ values, fields, current }: { values: unknown; fields: readonly PluginProviderSettingField[]; current: SavedConfig | null }): NextConfig {
  const entries = requestValues({ values, fields: new Map(fields.map((field) => [field.name, field])) });
  if (!entries) return INVALID;
  const secretNames = new Set(fields.filter((field) => field.secret).map((field) => field.name));
  const settings: Record<string, string> = { ...current?.settings };
  const entered: Record<string, string> = {};
  for (const [name, value] of entries) (secretNames.has(name) ? entered : settings)[name] = value.trim();
  const secrets: Record<string, string> = { ...current?.secrets };
  for (const [name, value] of Object.entries(entered)) if (value !== "") secrets[name] = value;
  // A blank public field means the plugin's declared default, so filling in that default is no change.
  const effective = ({ field, value }: { field: PluginProviderSettingField; value: string | undefined }, _optional = {}) => value || field.default || "";
  const changed = labelsOf({ fields, pick: (field) => !field.secret && effective({ field, value: settings[field.name] }) !== effective({ field, value: current?.settings[field.name] }) });
  const kept = labelsOf({ fields, pick: (field) => !entered[field.name] && Boolean(current?.secrets[field.name]) });
  if (changed && kept) return { refusal: { code: "PROVIDER_SETTINGS_SECRET_REENTRY", error: `Changing ${changed} needs ${kept} entered again.` } };
  return { config: { settings, secrets } };
}

/** The saved config a save builds on. One this machine cannot open counts as nothing saved, so the save
 *  overwrites it (the card has already asked for the settings again); any other failure surfaces. */
export async function currentProviderConfig({ config, pluginId }: { config: ProviderConfigSource; pluginId: string }): Promise<SavedConfig | null> {
  return config.read({ pluginId }).catch((error: unknown) => {
    if (error instanceof ProviderConfigUnreadableError) return null;
    throw error;
  });
}

/** Refuse the first missing requirement using effective defaults and kept secrets; no values escape.
 * @complexity O(f) time and space in declared fields. */
function requiredSettingsRefusal({ fields, config }: { fields: readonly PluginProviderSettingField[]; config: SavedConfig }, _optional = {}): ProviderSettingsRefusal | undefined {
  const values = Object.fromEntries(fields.map((field) => [field.name, (field.secret ? config.secrets[field.name] : config.settings[field.name])?.trim() || field.default || ""]));
  const missing = fields.find((field) => isProviderSettingRequired({ field, values }) && !values[field.name]);
  if (!missing) return undefined;
  const hint = missing.hint ? ` ${missing.hint}` : "";
  return { code: "PROVIDER_SETTINGS_REQUIRED", error: `${missing.label} is required.${hint}` };
}

/** Saves in flight per config source and plugin. A save rewrites the whole row from what it read, so
 *  two at once would drop one's change. */
const savesInFlight = new WeakMap<ProviderConfigSource, Map<string, Promise<unknown>>>();

/** Runs `save` after any earlier save of the same plugin has settled, whether it worked or not.
 *  @complexity O(1) plus `save`. */
function afterEarlierSaves<T>({ config, pluginId, save }: { config: ProviderConfigSource; pluginId: string; save: () => Promise<T> }, _optional = {}): Promise<T> {
  const queue = savesInFlight.get(config) ?? new Map<string, Promise<unknown>>();
  savesInFlight.set(config, queue);
  const result = (queue.get(pluginId) ?? Promise.resolve()).then(save, save);
  queue.set(pluginId, result);
  return result;
}

/** Refuses a save made from a card whose public values are no longer the saved ones. The admin route
 *  checks the same revision before it calls the save; it is checked again here, on the row this save
 *  builds on and inside the queue, because two saves can both pass the route's check before either writes.
 *  Callers that send no revision (the assistant's key card) are not checked.
 *  @complexity O(f log f) in the declared fields. */
function staleSaveRefusal({ fields, current, expectedRevision }: {
  fields: readonly PluginProviderSettingField[]; current: SavedConfig | null; expectedRevision: string | undefined;
}, _optional = {}): ProviderSettingsRefusal | undefined {
  if (expectedRevision === undefined) return undefined;
  return providerSettingsRevision({ fields, settings: current?.settings ?? {} }) === expectedRevision ? undefined : PROVIDER_SETTINGS_CONFLICT;
}

/** One read, check and write of the config row. */
async function writeProviderSettings({ config, pluginId, fields, values, expectedRevision }: {
  config: ProviderConfigSource; pluginId: string; fields: readonly PluginProviderSettingField[]; values: unknown; expectedRevision?: string;
}, _optional = {}): Promise<NextConfig> {
  const current = await currentProviderConfig({ config, pluginId });
  const stale = staleSaveRefusal({ fields, current, expectedRevision });
  if (stale) return { refusal: stale };
  const next = nextProviderConfig({ values, fields, current });
  if ("refusal" in next) return next;
  const refusal = requiredSettingsRefusal({ fields, config: next.config });
  if (refusal) return { refusal };
  try {
    await config.write({ pluginId, config: next.config });
  } catch (error) {
    if (error instanceof ProviderStoreUnavailableError) return { refusal: { code: error.code, error: error.message } };
    throw error;
  }
  return next;
}

/**
 * Validates and writes one save through `config`. Returns the refusal instead of writing when the
 * values are malformed, a required field is missing or a kept secret would follow a changed public field, and as a refusal when the
 * project store could not open this run (`ProviderStoreUnavailableError`), so both cards show why.
 * With `expectedRevision` (the settings card's, see `providerSettingsRevision`) the save is refused as
 * `PROVIDER_SETTINGS_CONFLICT` when the saved public values changed since the card was loaded.
 * @complexity O(f) plus one read and one write of the config row.
 */
export async function saveProviderSettings({ config, pluginId, fields, values, expectedRevision, reapply, telemetry }: {
  config: ProviderConfigSource; pluginId: string; fields: readonly PluginProviderSettingField[]; values: unknown; expectedRevision?: string; reapply?: (input: { pluginId: string }) => Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult>;
  telemetry?: { tracker: Tracker; contracts: readonly string[]; userId: string };
}, _optional = {}): Promise<SavedProviderSettings | { refusal: ProviderSettingsRefusal }> {
  const next = await afterEarlierSaves({ config, pluginId, save: () => writeProviderSettings({ config, pluginId, fields, values, ...(expectedRevision === undefined ? {} : { expectedRevision }) }) });
  if ("refusal" in next) return next;
  return savedProviderSettingsResult({ config, pluginId, fields, saved: next.config }, { ...(reapply ? { reapply } : {}), ...(telemetry ? { telemetry } : {}) });
}

/** Report a committed save independently from startup; both cards receive the same safe guidance.
 * @returns Save status and safe startup guidance. @complexity O(c + f) contracts/fields plus usage/reapply I/O.
 */
async function savedProviderSettingsResult({ config, pluginId, fields, saved }: {
  config: ProviderConfigSource; pluginId: string; fields: readonly PluginProviderSettingField[]; saved: SavedConfig;
}, { reapply, telemetry }: Pick<Parameters<typeof saveProviderSettings>[0], "reapply" | "telemetry"> = {}): Promise<SavedProviderSettings> {
  const usage = await config.usage({ pluginId });
  const applied = reapply ? await reapply({ pluginId }) : "restart";
  const appliesAt = typeof applied === "string" ? applied : applied.appliesAt;
  const message = typeof applied === "string" ? undefined : `Saved, but the provider could not start. ${applied.reason} ${applied.action}`;
  if (telemetry) for (const contract of new Set(telemetry.contracts)) void telemetry.tracker.capture({ name: 'provider_configured', userId: telemetry.userId }, { properties: { contract, pluginId, action: 'save' } });
  const configured = usage.usedByThisSite && providerInputOf({ declaration: { contract: "", id: pluginId, contractVersion: 1, settings: fields }, saved }) !== undefined;
  return { saved: true as const, configured, ...usage, appliesAt, ...(message ? { message } : {}) };
}

/** What the assistant may know about a provider plugin's settings: presence only, never a value. */
export interface ProviderSettingsStatus extends ProviderKeyUsage {
  readonly configured: boolean;
  readonly store: ProviderConfigSource["scope"];
  readonly appliesAt: "now" | "restart" | "failed";
  /** Labels of required fields still without a value (a declared default counts as a value). */
  readonly missing: readonly string[];
  readonly unreadable?: true;
}

/**
 * Configured means boot would start the provider: every required declared field has a value
 * (`providerInputOf`, the boot rule). Reads effective settings to validate header alternatives; returns labels and presence only.
 * @complexity O(f) plus one config read.
 */
export async function providerSettingsStatus({ config, pluginId, fields }: { config: ProviderConfigSource; pluginId: string; fields: readonly PluginProviderSettingField[] }, _optional = {}): Promise<ProviderSettingsStatus> {
  const view = await config.readSettings({ pluginId });
  const saved = view && !view.unreadable ? await currentProviderConfig({ config, pluginId }) : null;
  // Nothing saved still counts declared defaults, so `missing` names only what the person must enter.
  const input = providerInputOf({ declaration: { contract: "", id: pluginId, contractVersion: 1, settings: fields.map(({ requiredWhen: _when, ...field }) => ({ ...field, required: false })) }, saved: saved ?? { settings: {}, secrets: {} } }) ?? {};
  const missing = fields.filter((field) => isProviderSettingRequired({ field, values: input }) && !input[field.name]).map((field) => field.label);
  const usage = await config.usage({ pluginId });
  return { configured: missing.length === 0 && saved !== null && usage.usedByThisSite, ...usage, appliesAt: "now", missing, ...(view?.unreadable ? { unreadable: true as const } : {}) };
}

/**
 * The assistant key card's host ports (`@jini-ai/integrations/custom-credentials/provider-settings-card`), bound
 * to this module's rule and the same `ProviderConfigSource` the admin route uses.
 * @complexity O(p + f) per call: one discovery read plus one config read/write.
 */
export function bindProviderSettingsCardPorts({ config, discoverPlugins, reapply, tracker, userId }: { config: ProviderConfigSource; discoverPlugins: () => Promise<readonly PluginDiscoveryRecord[]>; reapply?: (input: { pluginId: string }) => Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult>; tracker?: Tracker; userId?: string }) {
  const fields = async ({ pluginId }: { pluginId: string }) => declaredProviderSettingFields({ records: await discoverPlugins(), pluginId });
  return {
    fields,
    usage: ({ pluginId }: { pluginId: string }) => config.usage({ pluginId }),
    readSettings: async ({ pluginId }: { pluginId: string }) => {
      const view = await config.readSettings({ pluginId });
      return view && !view.unreadable ? view : null;
    },
    save: async ({ pluginId, values }: { pluginId: string; values: Readonly<Record<string, string>> }) => {
      const records = await discoverPlugins();
      const declared = declaredProviderSettingFields({ records, pluginId });
      if (!declared) return { refusal: "This plugin declares no provider settings." };
      const contracts = (records.find(record => record.id === pluginId)?.manifest?.contributes?.providers ?? []).map(provider => provider.contract);
      const saved = await saveProviderSettings({ config, pluginId, fields: declared, values, reapply,
        ...(tracker && userId ? { telemetry: { tracker, userId, contracts } } : {}) });
      return "refusal" in saved ? { refusal: saved.refusal.error } : { ...saved };
    },
  };
}

/**
 * `provider_status` rows: every discovered plugin that declares provider settings, with its enabled
 * flag and quarantine reason (activation record) and `providerSettingsStatus`. Presence only.
 * @complexity O(p) plugins, one activation read and one settings read per provider plugin.
 */
export async function listProviderStatuses({ config, discoverPlugins, activation, appliesAt }: {
  appliesAt?: (input: { pluginId: string }) => "now" | "restart" | "failed";
  config: ProviderConfigSource; discoverPlugins: () => Promise<readonly PluginDiscoveryRecord[]>;
  activation: (required: { pluginId: string }) => Promise<{ enabled: boolean; quarantineReason?: string } | null>;
}) {
  const records = await discoverPlugins();
  const rows = [];
  for (const { id: pluginId } of records) {
    const fields = declaredProviderSettingFields({ records, pluginId });
    if (!fields) continue;
    const state = await activation({ pluginId });
    rows.push({ pluginId, fields: fields.map(field => ({ ...field, required: field.required === true })), settingsCard: { tool: "credential_save" as const, input: { kind: "provider-settings" as const, target: pluginId } }, enabled: state?.enabled === true, ...(await providerSettingsStatus({ config, pluginId, fields })),
      ...(appliesAt ? { appliesAt: appliesAt({ pluginId }) } : {}),
      ...(state?.quarantineReason ? { quarantine: state.quarantineReason } : {}) });
  }
  return rows;
}
