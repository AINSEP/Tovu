/**
 * @file Composition of the DNS change tools' ports (domains & DNS lots D1–D3).
 *
 * One authoritative resolver and one DNS provider registry per process: Jini's
 * `createDnsProviderRegistry` seeds the built-in `manual` provider as the default. Vendor providers
 * (plugin `tovu-dns-providers.json` contributions) are a later lot; nothing contributes one yet.
 * The binding store is per workspace and exists only where the composition has a content database.
 * The same ports back the due-bindings sweep `createServingApp` schedules ({@link createDomainBindingSweep}).
 */
import type { HttpClientPort } from "#src/platform/http/index";
import { createDnsProviderRegistry, type AuthoritativeDnsPort } from "@jini-ai/devops/dns";
import { sql } from "kysely";
import { createDomainBindingStore } from "@jini-ai/devops/dns/site/binding.repo";
import { verifyDueDomainBindings, type DnsChangePorts } from "@jini-ai/devops/dns/site/dns-changes";
import type { DnsChangeToolDeps } from "@jini-ai/devops/dns/site/tool-deps";
import type { RouteDeps } from "../../routes/types.js";
import { createAuthoritativeDnsResolver } from "./authoritative-dns.js";

import { contributeDomainDnsAndChangeTools } from "@jini-ai/devops/dns/site/dns-tools";
import { DOMAIN_DNS_EGRESS_POLICY, DOMAIN_DNS_PUBLIC_NAMES, bindDomainDnsChecks, createBundledPublicDnsResolver, createTlsProbe, listSavedHostingHosts } from "./domain-dns-adapters.js";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import type { createDefaultHttpClient } from "#src/platform/http/client";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";

type DnsRouteDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "contentKernel" | "mailDomainRequirements" | "mailSenderDomainVerification">;
type DnsShared = Pick<DnsChangePorts, "registry" | "resolver"> & { now: () => number; httpClient: DnsChangePorts["context"]["httpClient"] };

/** The process-wide resolver, registry, clock and adapted client. */
function sharedDnsPorts(required: { httpClient: HttpClientPort }, optional: { resolver?: AuthoritativeDnsPort; now?: () => number }): DnsShared {
  const resolver = optional.resolver ?? createAuthoritativeDnsResolver();
  const httpClient = { send: ({ request }: { request: Parameters<HttpClientPort["send"]>[0] }) => required.httpClient.send(request) };
  return { resolver, registry: createDnsProviderRegistry({ resolver }), now: optional.now ?? Date.now, httpClient };
}

/** One workspace's DNS ports; the binding store only where a content database exists. */
function workspaceDnsPorts(shared: DnsShared, routeDeps: Pick<RouteDeps, "workspaceId" | "contentKernel">): DnsChangePorts & { now: () => number } {
  const { registry, resolver, now, httpClient } = shared;
  return {
    registry,
    resolver,
    // Vendor credentials are resolved per provider in a later lot; `manual` needs none.
    context: { workspaceId: routeDeps.workspaceId, mode: "live", credentials: {}, httpClient, now },
    ...(routeDeps.contentKernel ? { bindings: createDomainBindingStore({ kernel: routeDeps.contentKernel, sql, workspaceId: routeDeps.workspaceId }) } : {}),
    now,
  };
}

/**
 * Build the per-request deps factory; the resolver and registry are shared across requests.
 * @param required.httpClient - The guarded Tovu client a vendor provider would call (unused by `manual`),
 *   adapted to Jini's object-shaped `send({ request })`.
 * @param optional.resolver - Authoritative resolver; default the `node:dns` adapter.
 * @param optional.now - Clock; default `Date.now`.
 * @complexity O(1) per call; no I/O until a tool runs.
 * @example createDnsChangeDepsFactory({ httpClient })(routeDeps)
 */
export function createDnsChangeDepsFactory(
  required: { httpClient: HttpClientPort },
  optional: { resolver?: AuthoritativeDnsPort; now?: () => number } = {},
): (routeDeps: DnsRouteDeps) => DnsChangeToolDeps {
  const shared = sharedDnsPorts(required, optional);
  return routeDeps => ({
    workspaceId: routeDeps.workspaceId,
    authorize: routeDeps.authorize,
    ...workspaceDnsPorts(shared, routeDeps),
    // Mail requirements reach DNS only through this port (`include: ["mail"]`).
    ...(routeDeps.mailDomainRequirements ? { mailRequirements: routeDeps.mailDomainRequirements } : {}),
    // The provider's own verdict stays beside, never inside, the DNS check (`mail_dns_status`).
    ...(routeDeps.mailSenderDomainVerification ? { senderDomainVerification: routeDeps.mailSenderDomainVerification } : {}),
  });
}

/**
 * The pre-bound due-bindings sweep `RouteDeps.verifyDueDomainBindings` carries for
 * `createServingApp`'s timer: same ports as the tools, over this workspace's binding store.
 * @complexity O(1) to build; each call is one `verifyDueDomainBindings` pass.
 * @example createDomainBindingSweep({ httpClient, workspaceId, contentKernel })({ limit: 10 })
 */
export function createDomainBindingSweep(
  required: { httpClient: HttpClientPort; workspaceId: string; contentKernel: NonNullable<RouteDeps["contentKernel"]> },
  optional: { resolver?: AuthoritativeDnsPort; now?: () => number } = {},
): (required: { limit: number }) => Promise<string[]> {
  const ports = workspaceDnsPorts(sharedDnsPorts(required, optional), { workspaceId: required.workspaceId });
  const bindings = createDomainBindingStore({ kernel: required.contentKernel, sql, workspaceId: required.workspaceId });
  return ({ limit }) => verifyDueDomainBindings({ limit }, { ...ports, bindings });
}

export function buildDomainDnsContribution({ createHttpClient, observability, bundledPluginsRoot }: {
  createHttpClient: typeof createDefaultHttpClient;
  observability?: ObservabilityPort;
  bundledPluginsRoot: string;
}, _optional = {}) {
  const domainDnsHttpClient = createHttpClient({ policy: DOMAIN_DNS_EGRESS_POLICY }, { observability });
  const domainDnsDiagnostics = { observe: ({ operation, outcome }: { operation: "dns" | "tls"; outcome: string }) => console.info(`[domain-dns] ${operation}: ${outcome}`) };
  const publicDnsResolver = createBundledPublicDnsResolver({ client: domainDnsHttpClient, sourceRoot: bundledPluginsRoot }, domainDnsDiagnostics);
  const dns = contributeDomainDnsAndChangeTools<AssistantToolRegistryDeps>({ createDnsDeps: createDnsChangeDepsFactory({ httpClient: domainDnsHttpClient }), createDeps: routeDeps => ({
    workspaceId: routeDeps.workspaceId,
    authorize: routeDeps.authorize,
    publicNames: DOMAIN_DNS_PUBLIC_NAMES,
    createChecks: bindDomainDnsChecks({ resolver: publicDnsResolver, probeTls: createTlsProbe(domainDnsHttpClient, domainDnsDiagnostics), listExpectedHosts: () => listSavedHostingHosts(routeDeps) }),
  }) });
  // This host has no registrar adapter. Keep the currently supported DNS actions discoverable.
  const needsRegistrar = "dns_replace_nameservers";
  return {
    ...dns,
    risk: new Map([...dns.risk].filter(([id]) => id !== needsRegistrar)),
    build: (...args: Parameters<typeof dns.build>) => dns.build(...args).filter(({ descriptor }) => descriptor.id !== needsRegistrar),
  };
}
