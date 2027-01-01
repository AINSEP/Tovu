import { redactedTovuError } from "@tovu/contracts/diagnostics-redaction";
import { postUpdateSearch } from "#src/contracts/core/tool-metadata/index";
import { listToolSiteTrash } from "./modules/sites.js";
import { processBuildRelease } from "./build-release.js";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { contributeSiteUpdateTools, type SiteUpdateCheckRuntime } from "#src/features/site-update/tools";
import type { AssistantToolContributions, AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import { contributeSitesListTools } from "#src/features/sites/index";
import { contributePostTools } from "#src/features/post/tool-registrations";

export function installSitesListTools({ contributions }: { contributions: AssistantToolContributions }, _optional = {}): void {
  const sitesList = contributeSitesListTools();
  contributions.contributors.register({ contribution: { ...sitesList,
    build: (deps: AssistantToolRegistryDeps) => sitesList.build({ ...deps, listTrashForTools: () => listToolSiteTrash({ deps }) }, undefined),
  } });
}

export function installPostTools({ contributions }: { contributions: AssistantToolContributions }, _optional = {}): void {
  const post = contributePostTools();
  contributions.contributors.register({ contribution: { ...post, build: (deps, surfaces) =>
    post.build(deps, surfaces).map(registration => {
      const { descriptor } = registration;
      if (descriptor.id !== "content_post_update") return registration;
      return { ...registration, descriptor: { ...descriptor, metadata: { ...descriptor.metadata, search: postUpdateSearch } } };
    }),
  } });
}

export function installSiteUpdateTools({ contributions }: { contributions: AssistantToolContributions }, _optional = {}): void {
  // Site update: absent unless the host composes a platform runtime as `siteUpdateRuntime` (desktop, self-hosted).
  // Only apply is now gated on that runtime; the status read can report unavailability.
  const siteUpdate = contributeSiteUpdateTools();
  contributions.contributors.register({ contribution: { ...siteUpdate, build: (deps: AssistantToolRegistryDeps & { siteUpdateRuntime?: SiteUpdateCheckRuntime | null; ownerPrincipalId?: Promise<string> }, surfaces) => siteUpdate.build({
    authorize: ({ ctx, permission }) => requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission }, { entityType: "site-update" }),
    // No owner id composed means no principal can match it, so every update approval is refused.
    readOwnerId: async () => { if (!deps.ownerPrincipalId) throw new Error("The installation owner is not known."); return await deps.ownerPrincipalId; },
    runtime: deps.siteUpdateRuntime ?? null,
    reportStatusFailure: ({ error }) => deps.tracker?.error({ error: redactedTovuError({ error }) }, { context: { operation: "site-update:status" } }),
    build: processBuildRelease({}),
  }, surfaces) } });
}
