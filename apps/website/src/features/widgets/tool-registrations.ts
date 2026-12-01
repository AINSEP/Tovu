import { toolMetadata } from "@jini-ai/core/tool-metadata/widgets";
/**
 * @file Widgets' half of ADR-049 Decision 4 (SPEC-043/ADR-047), the host binding: the catalog, the
 * twelve handlers, the authored risk map and the typed-error mapping live in `@jini-ai/cms/widgets`
 * (`buildWidgetsToolRegistrations`). This file supplies what is Tovu's: the route deps' two
 * write-path composers (`./deps.ts`), the plugin-hook refusal wrapper (`withPluginHookRefusals`:
 * the refusal class and its fixed wording are Tovu's), the search vocabulary and approval policy
 * (`toolMetadata`).
 */
import { withToolMetadata, type ToolContributor, type ToolRegistration } from "@jini-ai/core";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { buildWidgetsToolRegistrations, widgetsDerivedRisk, type WidgetsPackageToolDeps } from "@jini-ai/cms/widgets";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { withPluginHookRefusals } from "@jini-ai/plugins/host/hook-refusals";
import { buildWidgetsDeps, buildWidgetsRegionDeps, type WidgetsRouteDeps } from "./deps.js";

/**
 * The slice of the host's route deps the handlers read, plus the two composers of the write-path
 * deps bags (`buildWidgetsDeps`/`buildWidgetsRegionDeps`, which stay host code). They stay lazy: a
 * registry built for its descriptors alone is given route deps without the repos those bags read.
 */
function toPackageDeps({ routeDeps }: { routeDeps: WidgetsRouteDeps }, _optional = {}): WidgetsPackageToolDeps {
  return {
    authorize: routeDeps.authorize,
    workspaceId: routeDeps.workspaceId,
    idGen: routeDeps.idGen,
    entryRepo: routeDeps.entryRepo,
    entryRefsRepo: routeDeps.entryRefsRepo,
    widgetBindingRepo: routeDeps.widgetBindingRepo,
    composeWriteDeps: () => buildWidgetsDeps(routeDeps),
    composeRegionDeps: () => buildWidgetsRegionDeps(routeDeps),
    wrapHookRefusals: (handlers) => withPluginHookRefusals({ handlers }),
  };
}

export function buildWidgetsRegistrations(
  routeDeps: WidgetsRouteDeps,
  _surfaces?: AssistantSurfaceDeps,
): ToolRegistration[] {
  return withToolMetadata({ registrations: buildWidgetsToolRegistrations({ deps: toPackageDeps({ routeDeps }) }, { hostReads: contentReadVocabulary }), metadata: toolMetadata });
}

/**
 * Contributes Widgets' AI tools to the assistant's catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`, not by importing this
 * module. `assistant/tool-registrations.ts` no longer imports `buildWidgetsRegistrations`/
 * `widgetsDerivedRisk` by name; this is the seam that replaced it (2026-08-17, Stage 2 batch 2 — see
 * `tool-contribution-registry.ts`'s header for why: this edge used to close a module cycle with
 * `assistant`, and a one-directional `widgets -> assistant` registration call does not). Converting
 * `widgets` first in this batch (ahead of `content-types`/`forms`, which `widgets` itself imports)
 * was deliberate: it removes the `assistant -> widgets` static edge before either of those converts,
 * so a later `content-types -> assistant` or `forms -> assistant` edge cannot round-trip back through
 * `widgets` to close a new cycle the way `themes`/`post` did in the prior batch.
 */
export function contributeWidgetsTools(): ToolContributor<WidgetsRouteDeps, AssistantSurfaceDeps> {
  return { domain: "widgets", build: buildWidgetsRegistrations, risk: widgetsDerivedRisk };
}