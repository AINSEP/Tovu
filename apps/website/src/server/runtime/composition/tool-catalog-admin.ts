import type { AssistantToolContributions } from "#src/assistant/tool-registrations";
import { buildSitesAdminRegistrations, sitesAdminDerivedRisk } from "#src/features/sites/tool-registrations";
import { buildMediaProviderDeleteRegistrations, mediaProviderDeleteRisk } from "#src/features/permanent-delete/tool-registrations";
import { buildHeldBackRegistrations, heldBackDerivedRisk } from "#src/features/theme/tool-registrations";
import { buildMediaCaptionsRegistrations, mediaCaptionsRisk, buildMediaUsageRegistrations, mediaUsageRisk } from "#src/features/media/tool-registrations";
import { bindMediaProviderDelete } from "#src/features/media-generation/provider-card-host";
import { bindSitesAdminTools } from "./modules/sites.js";
import { bindHeldBackTools } from "./modules/theme-held-back.js";
import { bindMediaUsage } from "./modules/media.js";
import { accessRisk, buildAccessTools } from "./admin-operations.js";

/** The new admin operations use the existing host dependency bag at invocation. */
export function installAdminParityTools({ contributions }: { contributions: AssistantToolContributions }, _optional = {}): void {
  contributions.contributors.register({ contribution: { domain: "external-mcp-grants", risk: accessRisk, build: buildAccessTools } });
  contributions.contributors.register({ contribution: { domain: "media-usage", risk: mediaUsageRisk,
    build: deps => buildMediaUsageRegistrations(bindMediaUsage({ deps })) } });
  contributions.contributors.register({ contribution: { domain: "media-captions", risk: mediaCaptionsRisk, build: deps => buildMediaCaptionsRegistrations(deps) } });
  contributions.contributors.register({ contribution: { domain: "sites-admin", risk: sitesAdminDerivedRisk,
    build: (deps, surfaces) => buildSitesAdminRegistrations({ deps: bindSitesAdminTools({ deps }), surfaces }) } });
  contributions.contributors.register({ contribution: { domain: "theme-held-back", risk: heldBackDerivedRisk,
    build: (deps, surfaces) => buildHeldBackRegistrations({ deps: bindHeldBackTools({ deps }), surfaces }) } });
  contributions.contributors.register({ contribution: { domain: "media-provider-delete", risk: mediaProviderDeleteRisk,
    build: (deps, surfaces) => buildMediaProviderDeleteRegistrations({ deps: bindMediaProviderDelete({ deps }), surfaces }) } });
}
