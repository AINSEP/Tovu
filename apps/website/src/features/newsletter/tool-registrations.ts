import { buildNewsletterRegistrations as build, newsletterDerivedRisk, type NewsletterToolDeps as Deps } from "@jini-ai/user-management/newsletter/tool-registrations";
import { toNewsletterSendPipelineDeps as toSendPipelineDeps } from "@jini-ai/user-management/newsletter/tool-registrations.deps";
import { newsletterAgentToolCatalog } from "@jini-ai/user-management/newsletter/agent-tools";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { buildConfirmationDeps, buildSendPipelineDeps, buildSubscriptionsDeps } from "./deps-builders.js";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import type { ToolContributor } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";

export type NewsletterToolDeps = Omit<Deps, "catalog" | "hostReads" | "buildConfirmationDeps" | "buildSubscriptionsDeps" | "buildSendPipelineDeps">;

export function toNewsletterSendPipelineDeps(deps: NewsletterToolDeps, _optional: Record<string, never> = {}) {
  return toSendPipelineDeps({ ...deps, catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary,
    buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps }, _optional);
}

/** The package also ships a subscriber import. Ours (`import-tool.ts`) names the list on its card and
 *  stops between chunks, so theirs is left out: registered first, it would otherwise win the id. */
export function buildNewsletterRegistrations(deps: NewsletterToolDeps, surfaces?: AssistantSurfaceDeps) {
  return build({ ...deps, catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary, buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps, approvalToolHandler }, surfaces)
    .filter(({ descriptor }) => descriptor.id !== "newsletter_import_subscriptions");
}

export function contributeNewsletterTools(): ToolContributor<NewsletterToolDeps, AssistantSurfaceDeps> {
  // The import's risk entry belongs to the domain that wires it; two claims on one id are refused.
  const risk = new Map([...newsletterDerivedRisk].filter(([id]) => id !== "newsletter_import_subscriptions"));
  return { domain: "newsletter", build: buildNewsletterRegistrations, risk };
}

export { contributeNewsletterImportTools } from "./import-tool.js";
