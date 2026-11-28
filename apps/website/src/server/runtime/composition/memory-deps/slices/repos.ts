import { createLazyProxy } from "@jini-ai/core/primitives";
import { InMemoryRedirectRepo, RedirectHitSinkImpl } from "@jini-ai/cms/redirects";
import { InMemoryOutbox, InMemoryEventBus } from "@jini-ai/infra/events/memory-bus";
import { InMemoryRestorePointsRepo } from "@jini-ai/db/site/repo.memory";
import { InMemoryCommentRepo } from "@jini-ai/cms/comments";
import { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import { InMemoryAssetRenditionRepo } from "#src/features/media/index";
import { InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { TrashAwareInMemoryEntryRepo } from "@jini-ai/cms/entries";
import type { MediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { seededWorkspace } from "../../../configuration/seed.js";
import { type ContentDb, openContentDb } from "#src/platform/db/sqlite/content-db";
import { type TrashDb } from "#src/features/trash/index";
import { contentKernel } from '#src/platform/db/content-kernel';

export function composeMemoryRepos({ mediaAccessEvidence }: { mediaAccessEvidence: MediaAccessEvidence }, _optional = {}) {
  const redirectRepo = new InMemoryRedirectRepo();
  const redirectHitSink = new RedirectHitSinkImpl();
  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  // Admin-UI backend-gap closure (design-spec.md §0.4/§4.8, this dispatch): declared here (not
  // inline in the return object) so Recovery's `deepLinkRestorePointLookup` below reads the SAME
  // in-memory rows Database's restore-points routes write into, not a second, disconnected instance.
  const restorePointsRepo = new InMemoryRestorePointsRepo();
  // Local admin Trash, hermetic half. A plain Map resolved at CALL time, same as `deps.ts`'s —
  // never a module-level registry. Every domain whose delete path is wired to `deps.remove` in this
  // composition must be registered here; an unregistered type fails loudly at the call rather than
  // silently trashing something that could never be restored.
  const commentRepo = new InMemoryCommentRepo();
  // Hoisted here (from beside `changeSets` further down) for TWO reasons now: the apply loop's
  // `media.apply()` must write into the very stores the media routes and this file's own tests
  // read — constructed twice they would be two disconnected in-memory stores — and the media
  // `TrashAdapter` just below needs the same instance.
  const assetRenditionRepo = new InMemoryAssetRenditionRepo({}, { initialRows: [] });
  const mediaRepo = new InMemoryVersionedMediaRepo({}, { initialRows: [], renditionRepo: assetRenditionRepo });
  // Hoisted for the same reason: the `form_submission` `TrashAdapter` below must flip the marker on
  // the very store the Forms routes read.
  const formSubmissionRepo = new InMemoryFormSubmissionRepo();
  // ADR-031/ADR-023 (SPEC-033) — hoisted so the Comments module's `entryLookup` reads the SAME
  // in-memory entries the rest of the hermetic composition writes into (mirrors
  // `restorePointsRepo`'s identical hoisting rationale above) — and so the `widget` `TrashAdapter`
  // below flips the marker on the very store the widget routes read.
  const entryRepo = new TrashAwareInMemoryEntryRepo({ onWriteSettled: ({ repo }) => mediaAccessEvidence.invalidate({ owner: repo }) });
  const workspaceId = seededWorkspace.id;
  // Lazy so a root that never touches taxonomy or consent never opens this `:memory:` content db.
  const taxonomyDb = createLazyProxy<ContentDb>({ factory: () => openContentDb({ filePath: ":memory:" }) });
  const sqliteTrashDb = createLazyProxy<TrashDb>({ factory: () => contentKernel({ store: taxonomyDb }) });
  return { taxonomyDb, workspaceId, outbox, redirectRepo, commentRepo, mediaRepo, formSubmissionRepo, entryRepo, sqliteTrashDb, bus, redirectHitSink, assetRenditionRepo, restorePointsRepo };
}
