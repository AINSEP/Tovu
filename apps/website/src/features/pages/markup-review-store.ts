import { AsyncLocalStorage } from "node:async_hooks";
import { ToolInputError, type ToolRegistration } from "@jini-ai/core";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { PagesHtmlDocumentStoreFactory } from "@jini-ai/core/contracts/site/page-html-store";
import { addedMarkupResources, requireMarkupApproval } from "../../contracts/core/review-authored-markup.js";

type PageMarkupProposal = { id: string; html: string; resources: ReturnType<typeof addedMarkupResources> };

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
  { pagesHtmlStore, surfaces }: { pagesHtmlStore: PagesHtmlDocumentStoreFactory; surfaces?: HumanConfirmSurfaceDeps },
  _optional = {},
) {
  const reviewed = new AsyncLocalStorage<PageMarkupProposal>();
  const store: PagesHtmlDocumentStoreFactory = (scope, options) => {
    const document = pagesHtmlStore(scope, options);
    let before = "";
    const guard = ({ html }: { html: string }) => {
      const approval = reviewed.getStore();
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
      try {
        return await registration.handler(call, options);
      } catch (error) {
        if (!(error instanceof PageMarkupReviewRequired)) throw error;
        const { proposal } = error;
        await requireMarkupApproval({ ctx: call, surfaces, toolId, target: proposal.id, resources: proposal.resources }, options);
        return reviewed.run(proposal, () => registration.handler(call, options));
      }
    } };
  }

  return { store, wrap };
}
