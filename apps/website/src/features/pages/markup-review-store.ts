import { AsyncLocalStorage } from "node:async_hooks";
import { isNonArrayRecord, ToolInputError, type ToolRegistration } from "@jini-ai/core";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { PagesHtmlDocumentStoreFactory, PagesHtmlDocumentStoreScope } from "@jini-ai/core/contracts/site/page-html-store";
import type { PagesToolDeps } from "./tool-host.js";
import { addedMarkupResources, requireMarkupApproval } from "../../contracts/core/review-authored-markup.js";

type PageMarkupProposal = { id: string; html: string; resources: ReturnType<typeof addedMarkupResources> };
type PageWriteIntent = { convertRichText: boolean; approval?: PageMarkupProposal };
type PageRows = Pick<PagesToolDeps["postRepo"], "findById">;

/** An ordinary edit must keep a saved document in its existing format. */
async function requireExplicitConversion({ postRepo, scope }: { postRepo: PageRows; scope: PagesHtmlDocumentStoreScope }, _optional = {}) {
  const row = await postRepo.findById({ workspaceId: scope.workspaceId, id: scope.postId });
  if (row?.kind === "page" && row.bodyFormat !== "html" && Array.isArray(row.bodyJson.content) && row.bodyJson.content.length > 0) {
    throw new ToolInputError({ message: "This page has saved rich text. Edit it with content_post_get and content_post_update. Pass convertRichText: true only if the user asked to convert the page to HTML." });
  }
}

class PageMarkupReviewRequired extends Error {
  readonly proposal: PageMarkupProposal;

  constructor(proposal: PageMarkupProposal) {
    super("Page markup needs review");
    this.proposal = proposal;
  }
}

const PAGE_WRITES: ReadonlySet<string> = new Set(["pages_write_html", "pages_write_region", "pages_move_region"]);

/** Keep review outside the page's transaction without guessing what a region edit will save.
 * The shared writer runs its real validation and rolls back before review. On retry its normal
 * version check still applies, and the store accepts only the exact proposed document. */
export function bindPageMarkupReview(
  { pagesHtmlStore, postRepo, surfaces }: { pagesHtmlStore: PagesHtmlDocumentStoreFactory; postRepo: PageRows; surfaces?: HumanConfirmSurfaceDeps },
  _optional = {},
) {
  const calls = new AsyncLocalStorage<PageWriteIntent>();
  const store: PagesHtmlDocumentStoreFactory = (scope, options) => {
    const document = pagesHtmlStore(scope, options);
    let before = "";
    const guard = ({ html }: { html: string }) => {
      const approval = calls.getStore()?.approval;
      if (approval) {
        if (approval.id === scope.postId && approval.html === html) return;
        throw new ToolInputError({ message: "The page changed after markup review. Read it again and request a new approval." });
      }
      const resources = addedMarkupResources({ before, after: html });
      if (resources.length > 0) throw new PageMarkupReviewRequired({ id: scope.postId, html, resources });
    };
    return {
      read: async () => { before = await document.read(); return before; },
      capturedVersion: () => document.capturedVersion(),
      embedWarnings: () => document.embedWarnings?.() ?? [],
      ensureHtmlFormat: async (required, optional) => {
        // The authorized writer already checked the basis; the store still guards that same version.
        if (!calls.getStore()?.convertRichText) await requireExplicitConversion({ postRepo, scope });
        guard({ html: required.seedHtml });
        await document.ensureHtmlFormat(required, optional);
      },
      write: async (required, optional) => {
        guard(required);
        await document.write(required, optional);
      },
    };
  };

  function wrap({ registration }: { registration: ToolRegistration }, _options = {}): ToolRegistration {
    const toolId = registration.descriptor.id;
    if (!PAGE_WRITES.has(toolId)) return registration;
    return { ...registration, handler: async (ctx, options) => {
      const call = { ...ctx, input: structuredClone(ctx.input) };
      const input = { value: call.input };
      const intent = { convertRichText: isNonArrayRecord(input) && input.value.convertRichText === true };
      try {
        return await calls.run(intent, () => registration.handler(call, options));
      } catch (error) {
        if (!(error instanceof PageMarkupReviewRequired)) throw error;
        const { proposal } = error;
        await requireMarkupApproval({ ctx: call, surfaces, toolId, target: proposal.id, resources: proposal.resources }, options);
        return calls.run({ ...intent, approval: proposal }, () => registration.handler(call, options));
      }
    } };
  }

  return { store, wrap };
}
