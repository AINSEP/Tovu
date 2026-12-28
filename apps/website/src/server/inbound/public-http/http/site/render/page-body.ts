import { renderHtmlPageBody as renderBody } from "@jini-ai/cms/public-http/http/site/render/page-body";
import type { ResolveHtmlPageEmbedsResult } from "@jini-ai/cms/widgets/html";
import type { PublicPostRecord as PostRecord } from "@jini-ai/cms/posts/post";
import { postAuthorForContentHeader, withoutContentHeaderByline } from "#src/features/theme/static-render-content";
import { renderWidgetIr } from "./content-html.js";

export function renderHtmlPageBody(
  { html, resolved }: { html: string; resolved: ResolveHtmlPageEmbedsResult | undefined }, options: { postAuthor?: Pick<PostRecord, "id" | "slug" | "author" | "showAuthor">; postPresentation?: PostRecord } = {},
): string {
  const post = options.postAuthor;
  // Read the placement before removing it; the body is then rendered without the original.
  const byline = post ? postAuthorForContentHeader({ html, post }) : "";
  const body = post ? withoutContentHeaderByline({ html, post }) : html;
  return renderBody({ html: body, resolved, renderWidgetIr: ({ ir }) => renderWidgetIr(ir), postAuthorForHeader: () => byline }, options);
}
