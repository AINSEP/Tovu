import { readFileSync } from "node:fs";
import path from "node:path";
import { readAgentPluginPortableExtension } from "@jini-ai/agent-plugins/manifest";
import { bundledContributionSources } from "#src/features/agent-plugins/bundled-contribution-sources";
import { isIP } from "node:net";
import { ToolInputError } from "@jini-ai/core";
import { EgressRefusedError, type HttpClientPort } from "#src/platform/http/index";
import { type EgressPolicy } from "@jini-ai/core/contracts/runtime";
import { classifyAddress } from "@jini-ai/platform/http/guarded";
import { toolInputPublicNames, type DomainDnsToolDeps } from "@jini-ai/devops/dns/site/tools";
import { createDomainDnsChecks, readPublicDomain as readDiagnosticDomain, readPublicDnsName as readDiagnosticDnsName, type PublicDnsResolver, type DnsQuery, type DnsRecordType, type TlsStatus } from "@jini-ai/observability/domain-dns";
import type { RouteDeps } from "../../routes/types.js";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";

/** Host binding (K5): the domain/DNS tools validate hostnames with the DNS diagnostics' own validators. */
export const DOMAIN_DNS_PUBLIC_NAMES: DomainDnsToolDeps["publicNames"] = { readPublicDomain: readDiagnosticDomain, readPublicDnsName: readDiagnosticDnsName };
/** The same validators with refusals surfaced as the model-facing ToolInputError, for this file's adapters. */
const { readPublicDomain, readPublicDnsName } = toolInputPublicNames({ validators: DOMAIN_DNS_PUBLIC_NAMES });
const DIAGNOSTIC_HTTP_LIMITS = { timeoutMs: 15_000, maxResponseBytes: 65_536 };

/** Uses the existing pinned-public-peer guard, with no redirects, dev exemptions, or large bodies. */
export const DOMAIN_DNS_EGRESS_POLICY: EgressPolicy = {
  allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
  connectTimeoutMs: DIAGNOSTIC_HTTP_LIMITS.timeoutMs,
  maxResponseBytes: DIAGNOSTIC_HTTP_LIMITS.maxResponseBytes, maxDecompressedBytes: DIAGNOSTIC_HTTP_LIMITS.maxResponseBytes,
};
const TYPE_CODES: Record<DnsRecordType, number> = { A: 1, AAAA: 28, CNAME: 5, MX: 15, TXT: 16, NS: 2 };
const DNS_UNAVAILABLE = "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached.";
/** Refusals contain no raw resolver response or internal transport error detail. */
function dnsUnavailable(): ToolInputError { return new ToolInputError({ message: DNS_UNAVAILABLE }); }
type DnsAnswer = { type: number; name: string; data: string; TTL: number };
/** Validate bounded record fields before interpreting address data; invalid shapes refuse. O(1). */
function readAnswerFields({ row }: { row: Record<string, unknown> }, _options = {}): DnsAnswer {
  if (typeof row.type !== "number" || typeof row.name !== "string" || typeof row.data !== "string" || row.data.length > 4096) throw dnsUnavailable();
  if (typeof row.TTL !== "number" || !Number.isInteger(row.TTL) || row.TTL < 0) throw dnsUnavailable();
  return row as DnsAnswer;
}
/** Validates untrusted record shape and address class; bounded DNS strings are returned only as data. */
function readAnswer({ answer }: { answer: unknown }, _optional = {}): { type: number; value: string; ttl: number } {
  if (typeof answer !== "object" || answer === null) throw dnsUnavailable();
  const valid = readAnswerFields({ row: answer as Record<string, unknown> });
  let value = valid.data;
  if (valid.type === 1 || valid.type === 28) {
    if (isIP(valid.data) !== (valid.type === 1 ? 4 : 6)) throw dnsUnavailable();
    value = valid.type === 28 ? new URL(`https://[${valid.data}]/`).hostname.slice(1, -1) : valid.data;
    if (classifyAddress({ ip: value }) !== "public") throw new ToolInputError({ message: "domain_lookup_dns: public DNS returned a non-public address. Internal addresses cannot be inspected with this tool." });
  }
  return { type: valid.type, value, ttl: valid.TTL };
}
/** Preserve truncation/status precedence before inspecting answer records. O(1). */
function readDnsEnvelope({ payload }: { payload: unknown }, _options = {}): Record<string, unknown> {
  if (typeof payload !== "object" || payload === null) throw dnsUnavailable();
  const body = payload as Record<string, unknown>;
  if (body.TC === true) throw dnsUnavailable();
  if (body.Status !== 3 && body.Status !== 0) throw dnsUnavailable();
  return body;
}
/** Parses a capped public DoH response. No-data/NXDOMAIN remain distinct from failures. O(answers). */
function readDnsResponse({ bodyText, type }: { bodyText: string; type: DnsRecordType }, _optional = {}): DnsQuery {
  let payload: unknown;
  try { payload = JSON.parse(bodyText); } catch { throw dnsUnavailable(); }
  const body = readDnsEnvelope({ payload });
  if (body.Status === 3) return { type, status: "not-found", records: [] };
  const raw = body.Answer ?? [];
  if (!Array.isArray(raw) || raw.length > 50) throw dnsUnavailable();
  const records = raw.map((answer) => readAnswer({ answer })).filter(row => row.type === TYPE_CODES[type]).map(({ value, ttl }) => ({ value, ttl }));
  return { type, status: records.length ? "ok" : "no-data", records };
}
type DiagnosticOutcome = DnsQuery["status"] | TlsStatus["status"] | "refused";
interface DiagnosticOptions {
  /** Test seam for the whole-request deadline; production uses AbortSignal.timeout(15000). */
  createDeadline?: () => AbortSignal;
  /** Local outcome instrumentation; never includes domain names, record values, or certificate/error text. */
  observe?: (event: { operation: "dns" | "tls"; outcome: DiagnosticOutcome }) => void;
}

function diagnosticHttpOptions(options: Pick<DiagnosticOptions, "createDeadline">) {
  return { ...DIAGNOSTIC_HTTP_LIMITS, signal: options.createDeadline?.() ?? AbortSignal.timeout(DIAGNOSTIC_HTTP_LIMITS.timeoutMs) };
}

/** Creates a replaceable public-DNS resolver using only an injected guarded HTTP client. */
export function createPublicDnsResolver({ client, url }: { readonly client: HttpClientPort; readonly url: string }, options: DiagnosticOptions = {}): PublicDnsResolver {
  return { query: async ({ domain, type }) => {
    const hostname = readPublicDnsName({ value: domain, errorPrefix: "domain_lookup_dns" });
    let outcome: DiagnosticOutcome = "unavailable";
    try {
      const response = await client.send({ method: "GET", url: `${url}?${new URLSearchParams({ name: hostname, type })}`, headers: { Accept: "application/dns-json" }, ...diagnosticHttpOptions(options) });
      if (response.status !== 200 || response.bodyTruncated || Buffer.byteLength(response.bodyText) > DIAGNOSTIC_HTTP_LIMITS.maxResponseBytes) throw dnsUnavailable();
      const result = readDnsResponse({ bodyText: response.bodyText, type });
      outcome = result.status;
      return result;
    } catch (error) {
      if (error instanceof ToolInputError) {
        outcome = error.message === DNS_UNAVAILABLE ? "unavailable" : "refused";
        throw error;
      }
      throw dnsUnavailable();
    } finally {
      options.observe?.({ operation: "dns", outcome });
    }
  } };
}
const CERTIFICATE_FAILURES = new Set(["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_ALTNAME_INVALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_REVOKED", "CERT_SIGNATURE_FAILURE"]);
/** Classifies certificate errors by code, including wrapped causes, without reflecting raw messages. */
function isCertificateFailure({ error }: { error: unknown }, _optional = {}): boolean {
  for (let depth = 0; depth < 4 && typeof error === "object" && error !== null; depth++) {
    const record = error as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && CERTIFICATE_FAILURES.has(record.code)) return true;
    error = record.cause;
  }
  return false;
}
/** One HTTPS/443 HEAD validates trust/hostname/date through the existing TLS transport; never follows redirects. */
export function createTlsProbe(client: HttpClientPort, options: DiagnosticOptions = {}): (input: { domain: string }) => Promise<TlsStatus> {
  return async ({ domain }) => {
    const hostname = readPublicDomain({ value: domain, errorPrefix: "domain_tls_status" });
    let outcome: DiagnosticOutcome = "unavailable";
    try {
      const response = await client.send({ method: "HEAD", url: `https://${hostname}/`, headers: {}, ...diagnosticHttpOptions(options) });
      outcome = "verified";
      return { status: "verified", httpStatus: response.status };
    } catch (error) {
      if (error instanceof EgressRefusedError) {
        outcome = "refused";
        throw new ToolInputError({ message: `domain_tls_status: ${error.callerSafeMessage}` });
      }
      outcome = isCertificateFailure({ error }) ? "invalid" : "unavailable";
      return { status: outcome, httpStatus: null };
    } finally {
      options.observe?.({ operation: "tls", outcome });
    }
  };
}
/** Extracts safe HTTPS hostnames from saved URLs; credentials, ports, and private-name forms are discarded. */
function hostingHostname({ value }: { value: string }, _optional = {}): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    return readPublicDomain({ value: url.hostname, errorPrefix: "domain_check_dns" });
  } catch { return null; }
}
type SavedHostingDeps = Pick<RouteDeps, "workspaceId"> & {
  publishContentPeerRepo: Pick<RouteDeps["publishContentPeerRepo"], "listByWorkspace">;
  publishHistoryStore: Pick<RouteDeps["publishHistoryStore"], "list" | "listDestinationHistory">;
};
/** Reads only workspace-scoped peer URLs and the latest confirmed publish per target in a bounded history window. O(r log r) time and O(r) space for r saved URLs. */
export async function listSavedHostingHosts(deps: SavedHostingDeps): Promise<string[]> {
  const peers = await deps.publishContentPeerRepo.listByWorkspace({ workspaceId: deps.workspaceId });
  const history = await deps.publishHistoryStore.list({ workspaceId: deps.workspaceId, limit: 100 });
  // The window alone lets frequent publishes to one target push another target's last host out of it.
  const destinations = await deps.publishHistoryStore.listDestinationHistory({ workspaceId: deps.workspaceId });
  const seen = new Set<string>();
  const urls = peers.map(peer => peer.baseUrl);
  for (const row of destinations) if (row.reachable) urls.push(row.url);
  for (const row of history) {
    if (!row.reachable || seen.has(row.target)) continue;
    seen.add(row.target);
    urls.push(row.url);
  }
  return [...new Set(urls.map((value) => hostingHostname({ value })).filter((host): host is string => host !== null))].sort();
}

/** Reads the shipped public resolver declaration without activating or executing plugin code.
 * @param required Product-owned bundled root. @returns The single dns-json HTTPS endpoint.
 * @throws {ToolInputError} Missing, ambiguous or malformed resolver data; no fallback resolver. */
export function readBundledPublicDnsResolverUrl(required: { readonly sourceRoot: string }, _optional = {}): string {
  const urls: string[] = [];
  let sources;
  try { sources = bundledContributionSources({ ...required, filename: "plugin.json" }); } catch { throw dnsUnavailable(); }
  for (const plugin of sources) {
    let manifest: unknown;
    try { manifest = JSON.parse(readFileSync(path.join(plugin.packageRoot, "plugin.json"), "utf8")); }
    catch { continue; }
    const url = publicDnsDeclarationUrl({ manifest });
    if (url !== undefined) urls.push(url);
  }
  const url = urls[0];
  if (urls.length !== 1 || url === undefined) throw dnsUnavailable();
  return url;
}

/** Validate endpoint data while leaving request bounds, parsing and egress in the resolver. */
function publicDnsDeclarationUrl({ manifest }: { readonly manifest: unknown }, _optional = {}): string | undefined {
  const declaration = readAgentPluginPortableExtension({ value: manifest }, TOVU_AGENT_PLUGIN_IDENTITY_READ)?.publicDnsResolver;
  if (declaration === undefined) return undefined;
  return dnsJsonEndpointUrl({ declaration: declaration as { format?: unknown; url?: unknown } | null });
}

/** A shipped resolver must be an HTTPS dns-json endpoint without credentials or URL state. */
function dnsJsonEndpointUrl({ declaration }: { readonly declaration: { format?: unknown; url?: unknown } | null }, _optional = {}): string {
  if (declaration?.format !== "dns-json" || typeof declaration.url !== "string") throw dnsUnavailable();
  let url: URL;
  try { url = new URL(declaration.url); } catch { throw dnsUnavailable(); }
  if (!isBareHttpsEndpoint({ url })) throw dnsUnavailable();
  return declaration.url;
}

/** URL shape policy, independent of declaration shape and URL parsing. O(1). */
function isBareHttpsEndpoint({ url }: { url: URL }, _options = {}): boolean {
  if (url.protocol !== "https:" || url.username || url.password) return false;
  return !url.search && !url.hash;
}

/** Resolve immutable shipped metadata once. A failure refuses DNS queries without breaking catalog boot. */
export function createBundledPublicDnsResolver(required: { client: HttpClientPort; sourceRoot: string }, options: DiagnosticOptions = {}): PublicDnsResolver {
  try { return createPublicDnsResolver({ client: required.client, url: readBundledPublicDnsResolverUrl({ sourceRoot: required.sourceRoot }) }, options); }
  catch { return { query: async () => { throw dnsUnavailable(); } }; }
}

/**
 * Host binding (K5): the domain/DNS agent tools receive their checks factory from here, so the
 * engine tools never import the diagnostics package; the resolver, TLS probe and saved hostnames
 * are this host's own ports.
 * @complexity O(1); the checks run only when a tool handler calls them.
 */
export function bindDomainDnsChecks(ports: { resolver: PublicDnsResolver; probeTls(input: { domain: string }): Promise<TlsStatus>; listExpectedHosts(required: Record<string, never>): Promise<string[]> }, _optional: Record<string, never> = {}): DomainDnsToolDeps["createChecks"] {
  return ({ authorize }) => createDomainDnsChecks({ resolver: ports.resolver, probeTls: (input) => ports.probeTls(input), listExpectedHosts: (required) => ports.listExpectedHosts(required), authorize });
}
