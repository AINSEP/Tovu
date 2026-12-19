import { randomUUID } from "node:crypto";
import { ToolInputError } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { PostNotFoundError } from "@jini-ai/cms/posts/post";
import { TemplatePreviewRenderError } from "@jini-ai/cms/admin-http/routes/posts/template-preview-render";
import { createOwnSiteOpener } from "@jini-ai/integrations/web-screenshot/own-site-opener";
import type { OpenOwnSite } from "@jini-ai/integrations/web-screenshot/web-screenshot";
import { openLoopbackSiteServer, type FetchPublishedPageDeps } from "@jini-ai/diagnostics/web-evidence/published-page";
import type { RouteDeps } from "#src/server/routes/types";
import { getAdminPostByIdOrSlug } from "#src/features/post/index";
import { renderPostPreview } from "./post-preview.js";

export type DraftScreenshotDeps = Parameters<typeof renderPostPreview>[0]["deps"]
  & Pick<FetchPublishedPageDeps, "createSiteApp">
  & Pick<RouteDeps, "authorize">;

/** A private preview exists only on one capture's ephemeral listener. The public app and
 * the admin preview route keep their normal routing and authentication. */
export function openScreenshotSite(
  { deps, required }: { deps: DraftScreenshotDeps; required?: Parameters<OpenOwnSite>[0] },
  options: Parameters<OpenOwnSite>[1] = {},
): ReturnType<OpenOwnSite> {
  let preview: { path: string; html: string } | undefined;
  const opener = createOwnSiteOpener({
    themes: deps.themes,
    resolvePreviewPath: async ({ entryId, principalId }) => {
      preview = { path: `/.tovu-draft-preview-${randomUUID()}`,
        html: await draftHtml({ deps, entryId, principalId }, options) };
      return preview.path;
    },
    openLoopback: (_required, loopbackOptions) => {
      const page = preview;
      if (!page) return openLoopbackSiteServer({ deps }, loopbackOptions);
      return openLoopbackSiteServer({ deps: { createSiteApp: () => previewListener({ deps, page }, loopbackOptions) } }, loopbackOptions);
    },
  });
  return opener(required, options);
}

async function draftHtml(
  { deps, entryId, principalId }: { deps: DraftScreenshotDeps; entryId: string; principalId: string | undefined },
  { themeId }: { themeId?: string } = {},
): Promise<string> {
  if (!principalId) throw new ToolInputError({ message: "Sign in to capture a draft." });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
    workspaceId: deps.workspaceId, principalId, permission: "content.read" });
  try {
    const { post } = await getAdminPostByIdOrSlug({ deps: { repo: deps.postRepo }, input: { workspaceId: deps.workspaceId, idOrSlug: entryId } });
    const { html } = await renderPostPreview({ deps, input: { post } }, themeId === undefined ? {} : { themeId });
    return html;
  } catch (error) {
    if (error instanceof PostNotFoundError) throw new ToolInputError({ message: "That entry was not found. Check its ID and try again." });
    if (error instanceof TemplatePreviewRenderError) throw new ToolInputError({ message: error.message });
    throw error;
  }
}

function previewListener(
  { deps, page }: { deps: DraftScreenshotDeps; page: { path: string; html: string } },
  options: Parameters<FetchPublishedPageDeps["createSiteApp"]>[0],
): ReturnType<FetchPublishedPageDeps["createSiteApp"]> {
  const app = deps.createSiteApp(options);
  return (req, res) => {
    if (req.method !== "GET" || req.url !== page.path) return app(req, res);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(page.html);
  };
}
