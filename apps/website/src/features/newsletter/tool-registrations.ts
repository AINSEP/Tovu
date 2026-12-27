import { buildNewsletterRegistrations as build, newsletterDerivedRisk, type NewsletterToolDeps as Deps } from "@jini-ai/user-management/newsletter/tool-registrations";
import { toNewsletterSendPipelineDeps as toSendPipelineDeps } from "@jini-ai/user-management/newsletter/tool-registrations.deps";
import { newsletterAgentToolCatalog } from "@jini-ai/user-management/newsletter/agent-tools";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { buildConfirmationDeps, buildSendPipelineDeps, buildSubscriptionsDeps } from "./deps-builders.js";
import type { ToolContributor } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";

export type NewsletterToolDeps = Omit<Deps, "catalog" | "hostReads" | "buildConfirmationDeps" | "buildSubscriptionsDeps" | "buildSendPipelineDeps">;

export function toNewsletterSendPipelineDeps(deps: NewsletterToolDeps, _optional: Record<string, never> = {}) {
  return toSendPipelineDeps({ ...deps, catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary,
    buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps }, _optional);
}

export function buildNewsletterRegistrations(deps: NewsletterToolDeps, _surfaces?: AssistantSurfaceDeps) {
  return build({ ...deps, catalog: newsletterAgentToolCatalog, hostReads: contentReadVocabulary, buildConfirmationDeps, buildSubscriptionsDeps, buildSendPipelineDeps }, _surfaces);
}

export function contributeNewsletterTools(): ToolContributor<NewsletterToolDeps, AssistantSurfaceDeps> {
  return { domain: "newsletter", build: buildNewsletterRegistrations, risk: newsletterDerivedRisk };
}

export { contributeNewsletterImportTools } from "./import-tool.js";
