import { isNonArrayRecord } from "@jini-ai/core/records";
import type { PluginDeployHostKit } from "@jini-ai/devops/deploy";
import type { DeployTargetModule, DeployTargetRegistry, LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";

type Preview = NonNullable<DeployTargetModule["preview"]>;
type PreviewInput = Parameters<Preview>[0];

const ZONE_DETAILS = /^https:\/\/api\.cloudflare\.com\/client\/v4\/zones\/[a-f0-9]{32}$/i;
const DNS_NAME = /^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i;

function validDnsName(value: unknown): value is string {
  return typeof value === "string" && DNS_NAME.test(value);
}

function ownsZone({ account, name, accountId, hostname }: {
  account: unknown; name: string; accountId: unknown; hostname: string;
}, _optional = {}): boolean {
  return isNonArrayRecord(account) && Boolean(accountId) && account.id === accountId &&
    (hostname === name || hostname.endsWith(`.${name}`));
}

function nameserverList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 20 && value.every(validDnsName);
}

const UNDELEGATED_ZONE_STATES = new Set(["pending", "initializing", "moved"]);

function pendingDelegation({ result, hostname, accountId }: { result: unknown; hostname: string; accountId: unknown }, _optional = {}) {
  if (!isNonArrayRecord(result) || result.type !== "full" || !UNDELEGATED_ZONE_STATES.has(String(result.status))) return;
  const { name, name_servers: names, account } = result;
  if (!validDnsName(name) || !ownsZone({ account, name, accountId, hostname }) || !nameserverList(names)) return;
  return { domain: name, nameservers: [...new Set(names)], where: "registrar-nameservers", next: "save-wait-preview" } as const;
}

/** The pinned provider reads these assigned values but drops them on an inactive zone. Pick up
 * only its account-checked zone detail response, without changing that plugin's approval plan. */
function previewReads({ input, remember }: { input: PreviewInput; remember: (value: unknown) => void }, _optional = {}): PluginDeployHostKit {
  const { kit } = input;
  return { ...kit, fetch: async (url, init, options) => {
    const response = await kit.fetch(url, init, options);
    if (init.method === "GET" && response.ok && ZONE_DETAILS.test(url)) {
      const payload: unknown = await response.clone().json().catch(() => null);
      if (isNonArrayRecord(payload) && payload.success !== false) remember(payload.result);
    }
    return response;
  } };
}

function recordInstructions({ domains }: { domains: Record<string, unknown> }, _optional = {}) {
  if (!Array.isArray(domains.registrarRecords)) return [];
  return domains.registrarRecords.flatMap((record: unknown) => {
    if (!isNonArrayRecord(record) || typeof record.name !== "string" || typeof record.value !== "string") return [];
    if (record.type === "HTTP") return [{ type: "HTTP", name: record.name, value: record.value, where: "website-host" }];
    if (record.type !== "CNAME" && record.type !== "TXT") return [];
    return [{ type: record.type, name: record.name, value: record.value, where: "dns-records" }];
  });
}

function isRecordChangeRow(value: unknown): value is { type: string; name: string; content: string } {
  return isNonArrayRecord(value) && typeof value.type === "string" && typeof value.name === "string" && typeof value.content === "string";
}

function managedRecordChange(value: unknown) {
  if (!isNonArrayRecord(value) || typeof value.path !== "string" || !/\/dns_records(?:\/[^/]+)?$/.test(value.path)) return;
  if (value.method !== "DELETE" && value.method !== "POST") return;
  const remove = value.method === "DELETE";
  const row = remove ? value.before : value.body;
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
