import { seoForRequest } from "../../../../http/site/seo-render-context.js";
import type { Request } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import type { TemplateRenderDeps } from "../render-context/deps.js";
import { listingState } from "@jini-ai/cms/public-http/routes/site/pages/listing/listing-state";
import { isStaticExportRequest } from "../request-policy.js";

/** `deps` for this request, carrying its see-more batch request (if any) down to the listing render. */
export function withListingBatch<T extends RouteDeps>({ deps, req }: { deps: T; req: Request }, _optional: Record<string, never> = {}): T & Pick<TemplateRenderDeps, "listingBatch" | "listingPage"> {
  deps = { ...deps, seoDeps: seoForRequest({ req, deps: deps.seoDeps }) };
  const listingBatch = listingState.listingBatchRequestOf({ req });
  const listingPage = listingState.listingPageRequestOf({ req })?.page;
  const staticExport = typeof req.header === "function" && isStaticExportRequest(req);
  const pluginExportRender = deps.pluginExports?.forRender({ mode: staticExport ? "static" : "live" });
  const declaredScripts: import('@jini-ai/core/contracts/site/cookie-consent').DeclaredScript[] = [];
  const renderAssets = req.res?.locals?.siteConsentAssets as RouteDeps['documentAssets'];
  const documentAssets: RouteDeps['documentAssets'] = renderAssets ? ({ scripts, ...options }) => renderAssets({ scripts: [...scripts, ...declaredScripts], ...options }) : undefined;
  const commentsCursor = typeof req.query?.commentCursor === 'string' ? req.query.commentCursor : undefined;
  // A static export/static-publish has no `/api/site/comments` to post to, and a snapshot would keep a
  // comment public after it is trashed: like the assistant bubble, it ships an empty comments surface.
  // (`req.header` is absent only on the route tests' direct handler calls.)
  return { ...deps, pluginExportRender, listingBatch, listingPage, commentsCursor, declaredScripts, documentAssets,
    ...(staticExport ? { commentsProviders: undefined } : {}),
  };
}
