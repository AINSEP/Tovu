import type { InMemoryTrashRepo, TrashPort } from "@jini-ai/cms/trash";
import { createPublishContentApplyPort, type PublishContentApplyDeps } from "#src/features/publish-content/apply-port";
import { buildContentPublishPorts, buildPostPublishPorts } from "../../content-publish-ports.js";
import { rescanThemes, type discoverAllBuiltInThemes } from "#src/features/theme/index";
import type { InMemoryPostRepo } from "#src/features/post/index";
import type { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import type { InMemoryAssetBlobRepo, InMemoryBlobStore } from "@jini-ai/cms/media";
import type { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import type { InMemoryNavLocationBindingRepo } from "@jini-ai/cms/navigation";
import type { TrashAwareInMemoryMenuRepo } from "@jini-ai/cms/navigation/site/trash-aware-memory-menu-repo";
import type { RedirectsWriteDeps } from "@jini-ai/cms/redirects";
import { stockThemesDir } from "#src/platform/site-dir/product-root";

// The in-memory composition root's publish-content apply port. Hoisted out of the root's literal for the
// reason the root documents: the apply loop must read and write the SAME in-memory stores the routes
// expose, never a second disconnected instance. Both functions only assemble; every store comes in.
// The post bindings are shared; each root retains its own theme directory and refresh callback.

type ApplyPorts = PublishContentApplyDeps["ports"];

export interface MemoryPublishPortsInput {
  postRepo: InMemoryPostRepo;
  trashRepo: InMemoryTrashRepo;
  trash: TrashPort;
  mediaRepo: InMemoryVersionedMediaRepo;
  assetBlobRepo: InMemoryAssetBlobRepo;
  blobStore: InMemoryBlobStore;
  mediaContentTypeStore: InMemoryMediaContentTypeStore;
  redirectsWriteDeps: RedirectsWriteDeps;
  menuRepo: TrashAwareInMemoryMenuRepo;
  navLocationBindingRepo: InMemoryNavLocationBindingRepo;
  siteThemes: ReturnType<typeof discoverAllBuiltInThemes>;
  /** The repos `buildContentPublishPorts` assembles the content-type, taxonomy, entry, widget and settings ports from. */
  content: Parameters<typeof buildContentPublishPorts>[0];
}

/** The ports bag keyed by entityType (`type-registry.ts`'s `PublishContentPorts`). */
export function memoryPublishContentPorts(required: MemoryPublishPortsInput, _optional = {}): ApplyPorts {
  const { postRepo, trashRepo, trash, mediaRepo, assetBlobRepo, blobStore, mediaContentTypeStore, redirectsWriteDeps, menuRepo, navLocationBindingRepo, siteThemes, content } = required;
  return {
    post: buildPostPublishPorts({ postRepo, trashRepo, trash }),
    media: { repo: mediaRepo, assetBlobRepo, blobStore, contentTypeStore: mediaContentTypeStore },
    redirect: redirectsWriteDeps,
    menu: { repo: menuRepo, bindingRepo: navLocationBindingRepo },
    ...buildContentPublishPorts(content),
    "theme-files": {
      // S19 (S-F4) — same value `routeDeps.themesDir` (below) resolves to. See
      // `routes/types.ts`'s `themesDir` doc and `deps.ts`'s identical addition to this same
      // apply bag.
      themesDir: stockThemesDir(),
      onReplaced: () => {
        rescanThemes({ themes: siteThemes, dir: stockThemesDir() });
      },
    },
  };
}

export interface MemoryPublishApplyInput extends Pick<PublishContentApplyDeps, "workspaceId" | "clock" | "idGen" | "outbox" | "changeSets" | "authorize"> {
  bundleRepo: Parameters<typeof createPublishContentApplyPort>[0]["bundleRepo"];
  baselineRepo: Parameters<typeof createPublishContentApplyPort>[0]["baselineRepo"];
  runRepo: Parameters<typeof createPublishContentApplyPort>[0]["runRepo"];
  getSeedHash: Parameters<typeof createPublishContentApplyPort>[0]["getSeedHash"];
  ports: ApplyPorts;
}

export function memoryPublishContentApplyPort(required: MemoryPublishApplyInput, _optional = {}): ReturnType<typeof createPublishContentApplyPort> {
  return createPublishContentApplyPort({
    workspaceId: required.workspaceId,
    bundleRepo: required.bundleRepo,
    baselineRepo: required.baselineRepo,
    runRepo: required.runRepo,
    publishContentDeps: {
      workspaceId: required.workspaceId,
      clock: required.clock,
      idGen: required.idGen,
      outbox: required.outbox,
      changeSets: required.changeSets,
      authorize: required.authorize,
      ports: required.ports,
    } satisfies PublishContentApplyDeps,
    clock: required.clock,
    idGen: required.idGen,
    getSeedHash: required.getSeedHash,
  });
}
