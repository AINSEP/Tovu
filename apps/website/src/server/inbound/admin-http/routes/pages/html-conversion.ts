import { defineJsonRoute, err, ok, validationError } from "@jini-ai/core/contracts/server";
import { z } from "zod";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import type { PostRecord } from "@jini-ai/cms/posts/post";

export interface PageHtmlConversionDeps extends AdminJsonRoutePortDeps {
  editHtmlPermission: string;
  findPostById(input: { workspaceId: string; id: string }): Promise<PostRecord | null>;
  docBodyAsPageHtml(input: { bodyJson: PostRecord["bodyJson"] }): string;
}

export const pageHtmlConversionParams = z.strictObject({
  workspaceId: z.string().min(1),
  pageId: z.string().min(1),
});

export const pageHtmlConversionResponse = z.strictObject({
  html: z.string(),
  version: z.number().int(),
});

type PageHtmlConversion = z.infer<typeof pageHtmlConversionResponse>;

function checkedConversion({ value }: { value: PageHtmlConversion }, _optional = {}): PageHtmlConversion {
  const result = pageHtmlConversionResponse.safeParse(value);
  // Keep the rendered page and schema diagnostics out of the incident record.
  if (!result.success) throw new Error("Page HTML conversion returned an invalid response");
  return result.data;
}

async function readConversion({ pageId, deps }: { pageId: string; deps: PageHtmlConversionDeps }): Promise<PageHtmlConversion> {
  const post = await deps.findPostById({ workspaceId: deps.workspaceId, id: pageId });
  // The repository also returns trashed rows.
  if (!post || post.kind !== "page" || post.deletedAt) {
    return rejectRoute({ status: 404, error: "This page was not found.", code: "ENTRY_NOT_FOUND" });
  }
  if (post.bodyFormat === "html") {
    return rejectRoute({ status: 409, error: "This page is already an HTML page.", code: "CONCURRENT_EDIT" });
  }
  const html = deps.docBodyAsPageHtml({ bodyJson: post.bodyJson });
  // Writing an empty result would replace the page's content with nothing.
  if (!html.trim()) {
    return rejectRoute({ status: 422, error: "This page's content could not be turned into HTML, so nothing was changed.", code: "VALIDATION_ERROR" });
  }
  return { html, version: post.version };
}

/**
 * A document-format Page's content as HTML, for the admin's explicit "convert to HTML" step. Read only:
 * the conversion itself is the existing `PUT /pages/:pageId/html` with the returned `version`, so an
 * edit made in between is a conflict. Gated like that write (`pages.edit_html`).
 */
export const pageHtmlConversionRoute = defineJsonRoute<{ pageId: string }, PageHtmlConversion, PageHtmlConversionDeps, OperatorPrincipalRecord>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/pages/:pageId/html-conversion",
  parse: ({ params }) => {
    const result = pageHtmlConversionParams.safeParse(params);
    // Route params must identify both records before the repository receives a lookup.
    if (!result.success) return err({ error: validationError({ message: "A workspace and page ID are required." }) });
    return ok({ value: { pageId: result.data.pageId } });
  },
  handle: async ({ input, deps, authorize }) => {
    if (!authorize) throw new Error("pages html-conversion admin route has no authorizer");
    await authorize({ permission: deps.editHtmlPermission, entityType: "post" });
    const value = await readConversion({ pageId: input.pageId, deps });
    return ok({ value: checkedConversion({ value }) });
  },
});
