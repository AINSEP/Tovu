import { orFallback } from "@jini-ai/core/errors/idioms";
import { isNonArrayRecord } from "@jini-ai/core/records";
import type { PluginDeployHostKit } from "@jini-ai/devops/deploy";
import type { DeployTargetModule, DeployTargetRegistry, LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";

type Preview = NonNullable<DeployTargetModule["preview"]>;
type PreviewInput = Parameters<Preview>[0];

const DNS_NAME = /^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i;

function recordOf(value: unknown): Record<string, unknown> | undefined {
  const candidate = { value };
  return isNonArrayRecord(candidate) ? candidate.value : undefined;
}

function validDnsName(value: unknown): value is string {
  return typeof value === "string" && DNS_NAME.test(value);
}

function ownsZone({ account, name, accountId, hostname }: {
  account: unknown; name: string; accountId: unknown; hostname: string;
}, _optional = {}): boolean {
  return Boolean(accountId) && recordOf(account)?.id === accountId &&
    (hostname === name || hostname.endsWith(`.${name}`));
}

function nameserverList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 20 && value.every(validDnsName);
}

const UNDELEGATED_ZONE_STATES = new Set(["pending", "initializing", "moved"]);
const REGISTRAR_NAME_MAX = 80;

/** The nameservers the domain used when it was added at the provider, so possibly out of date. A
 * malformed list is dropped whole rather than trimmed. A server that is also in the new set stays out,
 * so the person is never told to remove one they must keep. An empty result still says the provider
 * reported a list, so the panel can tell "nothing to remove" from "not known". */
function previousNameservers({ value, assigned }: { value: unknown; assigned: readonly string[] }, _optional = {}): string[] | undefined {
  if (!nameserverList(value)) return;
  const keep = new Set(assigned.map(name => name.toLowerCase()));
  return [...new Map(value.map(name => [name.toLowerCase(), name])).values()].filter(name => !keep.has(name.toLowerCase()));
}

/** The registrar name arrives from the provider, so it is display text only: a trimmed single line
 * without control or invisible formatting characters, capped in length. */
function registrarName(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const text = Array.from(value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()).slice(0, REGISTRAR_NAME_MAX).join("").trim();
  return text || undefined;
}

function pendingDelegation({ result, hostname, accountId }: { result: unknown; hostname: string; accountId: unknown }, _optional = {}) {
  const zone = recordOf(result);
  if (zone?.type !== "full" || !UNDELEGATED_ZONE_STATES.has(String(zone.status))) return;
  const { name, name_servers: names, account } = zone;
  if (!validDnsName(name) || !ownsZone({ account, name, accountId, hostname }) || !nameserverList(names)) return;
  const nameservers = [...new Set(names)];
  const previous = previousNameservers({ value: zone.original_name_servers, assigned: nameservers });
  const registrar = registrarName(zone.original_registrar);
  return {
    domain: name, nameservers, ...(previous && { previousNameservers: previous }), ...(registrar && { registrar }),
    where: "registrar-nameservers", next: "save-wait-preview",
  } as const;
}

/** The pinned provider reads these assigned values but drops them on an inactive zone. Pick up
 * only a zone detail response, without changing that plugin's approval plan. The zone is recognised
 * by its shape, so no provider address lives here; `pendingDelegation` checks the account and name. */
function previewReads({ input, remember }: { input: PreviewInput; remember: (value: unknown) => void }, _optional = {}): PluginDeployHostKit {
  const { kit } = input;
  return { ...kit, fetch: async (url, init, options) => {
    const response = await kit.fetch(url, init, options);
    if (init.method === "GET" && response.ok) await rememberZone({ response, remember });
    return response;
  } };
}

async function rememberZone({ response, remember }: { response: Response; remember: (value: unknown) => void }, _optional = {}) {
  const payload = recordOf(await orFallback({
    work: () => response.clone().json(), fallback: null, step: "registrar preview zone details",
  }));
  if (payload && payload.success !== false && Array.isArray(recordOf(payload.result)?.name_servers)) remember(payload.result);
}

function recordInstructions({ domains }: { domains: Record<string, unknown> }, _optional = {}) {
  if (!Array.isArray(domains.registrarRecords)) return [];
  return domains.registrarRecords.flatMap((value: unknown) => {
    const record = recordOf(value);
    if (!record || typeof record.name !== "string" || typeof record.value !== "string") return [];
    if (record.type === "HTTP") return [{ type: "HTTP", name: record.name, value: record.value, where: "website-host" }];
    if (record.type !== "CNAME" && record.type !== "TXT") return [];
    return [{ type: record.type, name: record.name, value: record.value, where: "dns-records" }];
  });
}

function isRecordChangeRow(value: Record<string, unknown> | undefined): value is { type: string; name: string; content: string } {
  return typeof value?.type === "string" && typeof value.name === "string" && typeof value.content === "string";
}

function managedRecordChange(input: unknown) {
  const value = recordOf(input);
  if (typeof value?.path !== "string" || !/\/dns_records(?:\/[^/]+)?$/.test(value.path)) return;
  if (value.method !== "DELETE" && value.method !== "POST") return;
  const remove = value.method === "DELETE";
  const row = recordOf(remove ? value.before : value.body);
  if (!isRecordChangeRow(row)) return;
  return { action: remove ? "remove" : "add", type: row.type, name: row.name, value: row.content, where: "hosting-dns" };
}

function registrarInstructions({ domains, zone, input, hostname, resourceName }: {
  domains: NonNullable<Awaited<ReturnType<Preview>>["domains"]>; zone: unknown; input: PreviewInput; hostname: string; resourceName: string;
}, _optional = {}) {
  const domain = hostname.trim().toLowerCase().replace(/\.$/, "");
  const delegation = pendingDelegation({ result: zone, hostname: domain, accountId: input.credential.accountId });
  const records = recordInstructions({ domains: { ...domains } });
  const managedRecords = domains.changes.map(managedRecordChange).filter(change => change !== undefined);
  if (!delegation && records.length === 0 && managedRecords.length === 0) return;
  const attachFirst = pendingAttachment({ domains: { ...domains }, projectName: resourceName, hostname: domain });
  return { delegation, attachFirst, records, managedRecords, next: "save-wait-preview" };
}

function pendingAttachment({ domains, projectName, hostname }: {
  domains: Record<string, unknown>; projectName: string; hostname: string;
}, _optional = {}) {
  if (domains.dnsMode !== "external" || domains.status !== "not-attached") return;
  return { hostname, projectName, where: "hosting-dashboard" };
}

export function withRegistrarInstructions({ preview }: { preview: Preview }, _optional = {}): Preview {
  return async (input, optional = {}) => {
    const hostname = input.config.customDomain;
    if (typeof hostname !== "string" || !hostname.trim()) return preview(input, optional);
    let zone: unknown;
    const result = await preview({ ...input, kit: previewReads({ input, remember: value => { zone = value; } }) }, optional);
    const { domains } = result;
    if (!domains) return result;
    const instructions = registrarInstructions({ domains, zone, input, hostname, resourceName: result.resourceName });
    if (!instructions) return result;
    const enrichedDomains = { ...domains, registrarInstructions: instructions };
    return { ...result, domains: enrichedDomains };
  };
}

function bindTarget({ target }: { target: LoadedDeployTarget }, _optional = {}): LoadedDeployTarget {
  const preview = target.module.preview;
  return preview ? { ...target, module: { ...target.module, preview: withRegistrarInstructions({ preview }) } } : target;
}

/** Admin HTTP and assistant inspection share this same provider registry. */
export function bindRegistrarPreviews({ registry }: { registry: DeployTargetRegistry }, _optional = {}): DeployTargetRegistry {
  const targets = registry.list().map(target => bindTarget({ target }));
  const byId = new Map(targets.map(target => [target.descriptor.id, target]));
  return { ...registry, list: () => targets, get: id => byId.get(id) };
}
