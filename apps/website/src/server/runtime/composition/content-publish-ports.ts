import type { ContentTypeListPort, ContentTypeRepoPort, IndexProvisionerPort } from "@jini-ai/cms/content-types";
import type { FormDefinitionRepoPort } from "@jini-ai/core/contracts/site/cms-forms";
import type { PostRepoPort } from "@jini-ai/cms/posts/post";
import { createContentTargetPorts } from "@jini-ai/cms/taxonomy/site/content-targets";
import type { TovuPublishPorts } from "#src/features/publish-content/tovu-publish-ports";
import type { EntryPublishPorts } from "@jini-ai/cms/entries/publish-ports";
import type { TaxonomyPublishPorts } from "@jini-ai/cms/taxonomy/publish-ports";
import type { WidgetPublishPorts } from "@jini-ai/cms/widgets/publish-ports";
import { bindForgetRemovedEntity, bindRemoveEntity, type TrashPort, type TrashRepoPort } from "@jini-ai/cms/trash";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import { removeEntityWithoutBlocker } from "@jini-ai/cms/trash/site/remove-without-blocker";

/**
 * @file The one place the factory-built types (`repo-handler.ts`) get their ports from.
 *
 * Composition wiring, so it lives in the composition root (moved 2026-09-26 from
 * `features/publish-content/content-ports.ts`): it builds taxonomy's `createContentLookup`, and
 * `features/publish-content` value-importing `features/taxonomy` closed a module cycle.
 *
 * Every composition root (`composition/deps.ts`, `composition/app.ts`, `publish-content-seed-hash.ts`)
 * and the route bag (`routes/publish-content/deps.ts`) spreads `...buildContentPublishPorts(sources)`
 * into its `ports` literal. {@link ContentPublishSources} is named after the matching `RouteDeps`
 * fields, so the route bag passes its own deps straight through and a root passes the same local
 * consts it already hands to `routeDeps`. A new type adds its port here once, plus a source field in
 * each root only when it needs a repo no earlier type did — the compiler names every root that
 * forgot.
 */
export interface ContentPublishSources {
  readonly formDefinitionRepo: FormDefinitionRepoPort;
  readonly contentTypeRepo: ContentTypeRepoPort & ContentTypeListPort;
  readonly contentTypeIndexProvisioner: IndexProvisionerPort;
  readonly workspaceId: string;
  readonly postRepo: PostRepoPort;
  readonly taxonomyRepo: TaxonomyPublishPorts["taxonomies"];
  readonly termRepo: TaxonomyPublishPorts["terms"];
  readonly entryTermRepo: TaxonomyPublishPorts["entryTerms"];
  readonly taxonomyRevisionRepo: TaxonomyPublishPorts["revisions"];
  readonly stampWatermark: () => Promise<void> | void;
  readonly entryRepo: EntryPublishPorts["entries"] & WidgetPublishPorts["entries"];
  readonly entryRefsRepo: WidgetPublishPorts["entryRefs"];
  readonly widgetBindingRepo: WidgetPublishPorts["bindings"];
  readonly settingsRepo: TovuPublishPorts["site-setting"]["settings"];
  readonly principalRepo: TovuPublishPorts["site-setting"]["principals"];
  readonly presentationRepo: TovuPublishPorts["active-theme"]["presentation"];
  readonly themes: TovuPublishPorts["active-theme"]["themes"];
}

/** The ports keys this builder owns. */
export type ContentPublishPortKey =
  | "form"
  | "content-type"
  | "taxonomy"
  | "term"
  | "collection-entry"
  | "widget"
  | "widget-area"
  | "site-setting"
  | "active-theme";

/** @complexity O(1) — a field projection, no I/O. */
export function buildContentPublishPorts(sources: ContentPublishSources): Pick<TovuPublishPorts, ContentPublishPortKey> {
  const taxonomy: TaxonomyPublishPorts = {
    taxonomies: sources.taxonomyRepo,
    terms: sources.termRepo,
    entryTerms: sources.entryTermRepo,
    revisions: sources.taxonomyRevisionRepo,
    stampWatermark: sources.stampWatermark,
    ...createContentTargetPorts(sources),
  };
  const widget: WidgetPublishPorts = {
    entries: sources.entryRepo,
    contentTypes: sources.contentTypeRepo,
    entryRefs: sources.entryRefsRepo,
    bindings: sources.widgetBindingRepo,
    forms: sources.formDefinitionRepo,
  };
  return {
    taxonomy,
    term: taxonomy,
    form: { repo: sources.formDefinitionRepo },
    "content-type": { repo: sources.contentTypeRepo, indexProvisioner: sources.contentTypeIndexProvisioner },
    "collection-entry": { entries: sources.entryRepo, contentTypes: sources.contentTypeRepo, terms: taxonomy },
    widget,
    "widget-area": widget,
    "site-setting": { settings: sources.settingsRepo, principals: sources.principalRepo },
    "active-theme": { presentation: sources.presentationRepo, themes: sources.themes },
  };
}

/** Apply-only post ports retain the site's Trash service and rollback reporting. */
export function buildPostPublishPorts(
  { postRepo, trashRepo, trash }: { postRepo: PostRepoPort; trashRepo: TrashRepoPort; trash: TrashPort },
  _optional: Record<string, never> = {},
) {
  return {
    reportRollbackError: (message: string, diagnostic: string) => console.error(message, diagnostic),
    repo: postRepo,
    forgetRemoved: bindForgetRemovedEntity({ repo: trashRepo, entityType: POST_ENTITY_TYPE }),
    remove: removeEntityWithoutBlocker({ remove: bindRemoveEntity({ trash, entityType: POST_ENTITY_TYPE }) }),
  };
}
