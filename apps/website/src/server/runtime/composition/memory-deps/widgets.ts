import { createNavMenuReadModel } from "@jini-ai/cms/navigation";
import { widgetCollectionListPort } from "@jini-ai/cms/entries/site/public-list";
import { resolveMenuDoc } from "@jini-ai/cms/navigation";
import { resolveGalleryWidgetMedia } from "@jini-ai/cms/widgets/html";
import { buildWidgetHostPorts, READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { wireCoreResolvers } from "@jini-ai/cms/widgets/resolvers";
import { createMenuPageTargetResolver } from "#src/features/navigation/page-target-resolver";
import { createSiteTimeZonePort } from "@jini-ai/cms/settings/site/site-timezone";
import { getEffective } from "@jini-ai/core/settings";
import { createSiteTimeZoneFallbackReporter } from "@jini-ai/cms/settings/site/site-timezone-fallback";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { composeNavFormContentRepos } from "./slices/nav-form-content-repos.js";
import type { MemoryRootContext } from "./route-deps/context.js";

export interface MemoryWidgetsRequired {
  context: Pick<MemoryRootContext, "settingsRepo" | "entryRepo" | "mediaRepo" | "postRepo">;
  deferred: {
    transformDefinitionRepo: () => MemoryRootContext["transformDefinitionRepo"];
    mediaContentTypeStore: () => MemoryRootContext["mediaContentTypeStore"];
  };
}

/** Binds the memory root's widget readers; media ports are supplied only when a gallery renders. */
export function createMemoryWidgets(
  { context, deferred }: MemoryWidgetsRequired,
  { wireResolvers = wireCoreResolvers }: { wireResolvers?: typeof wireCoreResolvers } = {},
) {
  const { settingsRepo, entryRepo, mediaRepo, postRepo } = context;
  const { menuRepo, navLocationBindingRepo, formDefinitionRepo, contentTypeRepo, contentTypeIndexProvisioner, entryRefsRepo, widgetBindingRepo } = composeNavFormContentRepos({  });
  // SPEC-043/ADR-047 (widgets, Fable adversarial-review fix 2026-07-21) — mirrors `apps/website/src/server/runtime/composition/deps.ts`'s
  // identical fix: without this, no test exercising the real HTTP path ever ran a dynamic widget
  // type (`menu`/`recent-entries`/`contact-form`) through its actual resolver, only test doubles.
  // No site directory means no creation zone; an unset `core.site.timezone` uses the server's zone.
  const siteTimeZone = createSiteTimeZonePort({ settingsRepo, getEffective, reportFallback: createSiteTimeZoneFallbackReporter({ logger: createConsoleLogger({ prefix: "" }) }) });
  wireResolvers({
    siteTimeZone,
    crypto: globalThis.crypto,
    // Defer captures: media MIME metadata is assembled later in this composition root.
    galleryMedia: ({ refs, context }) => resolveGalleryWidgetMedia({ refs, context, deps: {
      host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES }, {}), entryRepo, mediaRepo, transformRepo: deferred.transformDefinitionRepo(), mediaContentTypeStore: deferred.mediaContentTypeStore(),
    } }),
    menus: { resolveMenuDoc },
    collectionList: widgetCollectionListPort,
    resolveMenuTargetHref: createMenuPageTargetResolver({ postRepo }),
    entryList: entryRepo,
    navMenuReadModel: createNavMenuReadModel({ menuRepo, bindingRepo: navLocationBindingRepo }),
    formDefinitionRepo: { findById: formDefinitionRepo.findById.bind(formDefinitionRepo), findBySlug: formDefinitionRepo.findBySlug.bind(formDefinitionRepo) },
    contentTypes: contentTypeRepo,
  });
  return { menuRepo, navLocationBindingRepo, formDefinitionRepo, contentTypeRepo, contentTypeIndexProvisioner, entryRefsRepo, widgetBindingRepo, siteTimeZone };
}

