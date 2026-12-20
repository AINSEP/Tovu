import { toolMetadata } from '../../contracts/core/tool-metadata/theme.js';
import { adaptLegacyAuthorize } from "@jini-ai/cms/core";
import { ToolInputError } from "@jini-ai/core";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, type DerivedRiskByToolId, type ToolRegistration, type AgentToolDefinition } from "@jini-ai/core";
import { requireToolPermission } from "@jini-ai/cms/core";
import { type AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { ToolContributor } from "@jini-ai/core";
import type { DiscoveredTheme } from "./theme.js";
import { setThemePagePublished, ThemePagePublicationError } from "./page-publication.js";
import { ThemePathError } from "./theme-files.js";

/** Same service dependencies as the admin page-publication route. */
export interface Deps { workspaceId: string; authorize: AuthorizeFn; themes: DiscoveredTheme[]; themesDir: string; }
export const catalog: AgentToolDefinition[] = [{
  name: "theme_set_page_published",
  description:
    "Publish or unpublish a standalone HTML page inside a static-tier theme (such as about or pricing) by updating its theme.json publication list.\n" +
    "Use when: showing or hiding a standalone static-theme page on the live site after checking eligible pages with theme_list_page_publications.\n" +
    "Don't use when: listing which standalone theme pages are published (use theme_list_page_publications instead), publishing or unpublishing a CMS post/page (use content_post_update instead), switching the active theme (use theme_set_active instead), or pushing content to a remote site.\n" +
    "Arguments: themeId — required non-empty static theme id from content_read.theme/theme_list; page — required standalone page id without .html (e.g. 'about'; cannot be 'admin', 'api', index, 404, or a template shell); published — required boolean (true to publish, false to hide).\n" +
    "Returns: { page, published, publishedPages }.\n" +
    "Side effects: Writes theme.json in the theme folder and reloads the live theme. Reversible by calling again with the opposite published boolean. Does not modify CMS posts or change the active theme.\n" +
    "Fails when: caller lacks theme.set permission, or throws ToolInputError if themeId/page/published are invalid or if setThemePagePublished throws ThemePagePublicationError or ThemePathError (missing theme, non-static tier, or ineligible page).\n" +
    'Keywords: publish theme page, unpublish static page, toggle theme page visibility. Example requests: "Publish the about page in my studio theme"; "Hide the pricing page in the static theme".',
  sideEffects: "mutates-durable-state",
  authorization: { permission: "theme.set" },
  inputExample: { themeId: "studio", page: "about", published: true }, inputSchema: { type: "object", additionalProperties: false, required: ["themeId", "page", "published"], properties: {
    themeId: { type: "string", minLength: 1 }, page: { type: "string", minLength: 1, description: "Standalone page id, without .html, for example about. Cannot be admin or api (case-insensitive)." }, published: { type: "boolean" },
  } },
}];
export const derivedRisk: DerivedRiskByToolId = new Map([
  // setThemePagePublished -> writeThemeFile(theme.json) + reload live themes: durable file write.
  ["theme_set_page_published", "mutates-durable-state"],
]);

/**
 * Wires the shared page-publication service after authorization and shape validation.
 * @param deps - Workspace, permission checker and theme service dependencies.
 * @returns One reversible mutation registration.
 * @throws ToolInputError for expected refusals; unexpected service faults propagate.
 * @complexity O(1) wiring; execution follows setThemePagePublished.
 */
export function buildRegistrations(deps: Deps): ToolRegistration[] {
  return buildDomainRegistrations({ metadata: toolMetadata, domain: "theme-set-page-published", catalogModule: "features/theme/page-publish-tool.ts", catalog: indexCatalogById({ catalog: catalog }), derivedRisk,
    handlers: { theme_set_page_published: async ctx => {
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "theme.set" }, { entityType: "presentation" });
      const input = requireInputRecord({ input: ctx.input });
      if (typeof input.themeId !== "string" || input.themeId.trim() === "") throw new ToolInputError({ message: "themeId must be a non-empty string." });
      if (typeof input.page !== "string" || input.page.trim() === "") throw new ToolInputError({ message: "page must be a non-empty string." });
      if (typeof input.published !== "boolean") throw new ToolInputError({ message: "published must be a boolean." });
      try {
        ctx.signal.throwIfAborted();
        return setThemePagePublished(deps, { themeId: input.themeId, page: input.page, published: input.published });
      } catch (error) {
        if (error instanceof ThemePagePublicationError || error instanceof ThemePathError) throw new ToolInputError({ message: error.message });
        throw error;
      }
    } },
  });
}

/** Contributes its own domain, preserving the theme file-operation tools. */
export function contributeThemeSetPagePublishedTools(): ToolContributor<Deps, unknown> {
  return { domain: "theme-set-page-published", build: buildRegistrations, risk: derivedRisk };
}
