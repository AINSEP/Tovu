import { toolMetadata } from '@jini-ai/core/tool-metadata/site-evidence';
import { ToolInputError, buildDomainRegistrations, indexCatalogById, requireInputRecord, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import type { HttpClientPort } from "#src/platform/http/index";
import type { ToolContributor } from "@jini-ai/core";

import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import {
  OriginNotVerifiedError,
  type OriginRegistryPort,
} from "@jini-ai/core/contracts/server/verified-origin";
import { siteEvidenceAgentToolCatalog, SITE_EVIDENCE_TOOL_ID } from "@jini-ai/observability/web-evidence/agent-tools";
import { SITE_EVIDENCE_LIMITS, type SiteEvidenceBrowserFactory } from "@jini-ai/observability/web-evidence";
// Browser/privacy rationale: Jini/packages/diagnostics/src/web-evidence/browser-port.ts; serialized DOM rationale: page-structure-script.ts beside it.
import { collectPageEvidence } from "./collect-page-evidence.js";
import { playwrightModuleLoader } from "#src/platform/headless-browser/playwright-loader";
import { openPlaywrightSiteEvidenceBrowser, createRequestRouter, fetchOwnSiteResource, PUBLIC_RENDER_LAUNCH_OPTIONS } from "@jini-ai/observability/web-evidence/playwright";

/**
 * Gate published-page evidence at content.read: headers and request hosts are public observations.
 * Launch the browser on demand; an injected factory supports hosts without a browser installation.
 * Jini diagnostics owns the value-free browser contract in web-evidence/browser-port.ts.
 */
const siteEvidenceDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  // -> collectPageEvidence(): one origin lookup + up to 5 GET page loads. Writes nothing, anywhere.
  [SITE_EVIDENCE_TOOL_ID, "none"],
]);

const CATALOG_BY_ID = indexCatalogById({ catalog: siteEvidenceAgentToolCatalog });

// `--no-sandbox` is required to launch Chromium as a non-root user inside a container without
// granting SYS_ADMIN. Acceptable here and only here: this browser opens exactly one origin —
// the operator's own site — never arbitrary attacker-chosen URLs, so the sandbox is not the
// boundary doing the security work; Jini's web-evidence/same-origin.ts is.
const TOVU_BROWSER_LAUNCH_OPTIONS = {
  headless: true,
  args: [...PUBLIC_RENDER_LAUNCH_OPTIONS.args, "--no-sandbox"],
};

export interface SiteEvidenceToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  originRegistry: OriginRegistryPort;
  /** Test seam. Absent in production, where {@link openPlaywrightSiteEvidenceBrowser} is used. */
  siteEvidenceBrowser?: SiteEvidenceBrowserFactory;
}

/** Reject malformed path input before launching a browser; Jini owns per-path capture bounds. */
export function readPathsArgument(input: Readonly<Record<string, unknown>>): readonly string[] {
  const raw = input.paths;
  if (!Array.isArray(raw)) {
    throw new ToolInputError({ message: "'paths' is required and must be an array of site-relative path strings, e.g. ['/', '/legal/privacy']" });
  }
  if (raw.length === 0) {
    throw new ToolInputError({ message: "'paths' must contain at least one site-relative path" });
  }
  const paths: string[] = [];
  for (const [index, value] of raw.entries()) {
    if (typeof value !== "string") {
      throw new ToolInputError({ message: `'paths[${index}]' must be a string, got ${typeof value}` });
    }
    paths.push(value);
  }
  return paths;
}

/** Reads one optional evidence capture flag without coercing caller input. */
function readOptionalEvidenceFlag(
  { input, name }: { input: Readonly<Record<string, unknown>>; name: "collectAccessibility" | "collectPerformance" },
  _options: Record<string, never> = {},
): boolean | undefined {
  const value = input[name];
  if (value !== undefined && typeof value !== "boolean") {
    throw new ToolInputError({ message: `'${name}' must be a boolean when provided` });
  }
  return value;
}

/**
 * Reads optional consent, accessibility and on-demand performance arguments.
 *
 * @throws {ToolInputError} If either is present with the wrong type.
 * @complexity O(1).
 */
export function readOptionalEvidenceArguments(input: Readonly<Record<string, unknown>>, _options: Record<string, never> = {}): {
  readonly consentAcceptSelector?: string;
  readonly collectAccessibility?: boolean;
  readonly collectPerformance?: boolean;
} {
  const selector = input.consentAcceptSelector;
  if (selector !== undefined && typeof selector !== "string") {
    throw new ToolInputError({ message: "'consentAcceptSelector' must be a CSS selector string when provided" });
  }
  const collectAccessibility = readOptionalEvidenceFlag({ input, name: "collectAccessibility" });
  const collectPerformance = readOptionalEvidenceFlag({ input, name: "collectPerformance" });
  return {
    ...(typeof collectPerformance === "boolean" ? { collectPerformance } : {}),
    ...(typeof selector === "string" && selector.trim().length > 0 ? { consentAcceptSelector: selector.trim() } : {}),
    ...(typeof collectAccessibility === "boolean" ? { collectAccessibility } : {}),
  };
}

export function buildSiteEvidenceRegistrations(routeDeps: SiteEvidenceToolDeps, { httpClient }: { httpClient?: HttpClientPort } = {}): ToolRegistration[] {
  const evidenceClient: Parameters<typeof createRequestRouter>[0]["httpClient"] | undefined = httpClient
    ? { send: ({ request }) => httpClient.send(request) } : undefined;
  const handlers: Record<string, ToolHandler> = {
    [SITE_EVIDENCE_TOOL_ID]: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "content.read" }, { entityType: "post" });
      const paths = readPathsArgument(input);
      const optional = readOptionalEvidenceArguments(input);
      try {
        return await collectPageEvidence(
          {
            workspaceId: routeDeps.workspaceId,
            originRegistry: routeDeps.originRegistry,
            openBrowser: routeDeps.siteEvidenceBrowser ?? (required => openPlaywrightSiteEvidenceBrowser(required, {
              moduleLoader: playwrightModuleLoader,
              launchOptions: httpClient ? TOVU_BROWSER_LAUNCH_OPTIONS : { headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] },
              ...(evidenceClient ? { routerFactory: ({ originBaseUrl, signal }) => createRequestRouter({
                httpClient: evidenceClient, ownSiteFetch: fetchOwnSiteResource,
                allowedOrigins: [new URL(originBaseUrl).origin], signal,
              }, { preserveOwnSiteCookies: true }) } : {}),
            })),
            paths,
          },
          optional,
        );
      } catch (error) {
        if (error instanceof OriginNotVerifiedError) {
          // Missing verified origin is an actionable configuration gap; ADR-040 forbids guessing one.
          return {
            collected: false,
            reason:
              "This workspace has no verified canonical origin registered, so there is no site origin to " +
              "load pages from. Rendered-page evidence cannot be collected here. Report this as " +
              "'cannot-determine' and ask the operator to register the site's public origin.",
            limits: SITE_EVIDENCE_LIMITS,
          };
        }
        throw error;
      }
    },
  };
  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "site-evidence",
    catalogModule: "@jini-ai/observability/web-evidence/agent-tools",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: siteEvidenceDerivedRisk,
  });
}

/**
 * Contributes the site-evidence tool to the assistant's catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`.
 */
export function contributeSiteEvidenceTools(options: { httpClient?: HttpClientPort } = {}, _optional = {}): ToolContributor<SiteEvidenceToolDeps, unknown> {
  return { domain: "site-evidence", build: deps => buildSiteEvidenceRegistrations(deps, options), risk: siteEvidenceDerivedRisk };
}
