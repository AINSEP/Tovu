import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { TemplatePreviewRenderError } from "@jini-ai/cms/admin-http/routes/posts/template-preview-render";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { PostNotFoundError } from "@jini-ai/cms/posts/post";
import { ToolInputError } from "@jini-ai/core";
import { openLoopbackSiteServer } from "@jini-ai/observability/web-evidence/published-page";
import { createOwnSiteOpener } from "@jini-ai/integrations/web-screenshot/own-site-opener";
import { CAPTURE_LIMITS, type OpenOwnSite } from "@jini-ai/integrations/web-screenshot/web-screenshot";

import { getAdminPostByIdOrSlug } from "#src/features/post/index";
import { renderPostPreview } from "#src/server/runtime/composition/admin-http/post-preview";
import type { ContentRouteDeps } from "#src/server/runtime/composition/modules/content";
import type { RouteDeps } from "#src/server/routes/types";

export type DraftCaptureDeps = ContentRouteDeps & Pick<RouteDeps, "createSiteApp">;

const DRAFT_PATH = "/draft-preview";
const DRAFT_COOKIE = "tovu_draft_preview";

/**
 * The own-site opener for `web_screenshot_page`, including unpublished entries.
 *
 * The capture browser has no admin session and must not be given one, so a draft is rendered up
 * front, as the calling person, and served only by the loopback server opened for that one capture.
 */
export function createDraftCaptureOpener(deps: DraftCaptureDeps, _optional = {}): OpenOwnSite {
  return (required, optional = {}) => {
    const draft = createCaptureDraft();
    return createOwnSiteOpener({
      themes: deps.themes,
      resolvePreviewPath: async ({ entryId, principalId }) =>
        draft.hold(await prepareDraft({ deps, entryId, principalId: principalId ?? "" }, { themeId: optional.themeId })),
      // Jini owns the loopback server; the draft answers its own paths ahead of the site app.
      openLoopback: (_required, loopback) => openLoopbackSiteServer({ deps: { createSiteApp: (options) => {
        const site = deps.createSiteApp(options);
        return (req, res) => { if (!draft.answer(req, res)) site(req, res); };
      } } }, loopback),
    })(required, optional);
  };
}

/** The browser's capture deadline starts after rendering, so bound preview preparation here. */
async function prepareDraft(required: Parameters<typeof renderDraft>[0], optional: Parameters<typeof renderDraft>[1] = {}) {
  const deadline = AbortSignal.timeout(CAPTURE_LIMITS.baseMs);
  const subscription = new AbortController();
  const timedOut = once(deadline, "abort", { signal: subscription.signal }).then(() => {
    throw new ToolInputError({ message: "web_screenshot_page: the draft preview did not finish in time. Open the entry in the editor to check its preview and retry." });
  });
  try {
    return await Promise.race([renderDraft(required, optional), timedOut]);
  } finally {
    subscription.abort();
  }
}

/** Runs before any server is opened, so a refusal serves nothing. An empty principal is left to be denied. */
async function renderDraft(
  { deps, entryId, principalId }: { deps: DraftCaptureDeps; entryId: string; principalId: string },
  { themeId }: { themeId?: string },
): Promise<string> {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission: "content.read" }, { entityType: "post" });
  try {
    const { post } = await getAdminPostByIdOrSlug({ deps: { repo: deps.postRepo }, input: { workspaceId: deps.workspaceId, idOrSlug: entryId } });
    return (await renderPostPreview({ deps, input: { post } }, { themeId })).html;
  } catch (error) {
    throw draftRefusal({ error, entryId });
  }
}

function draftRefusal({ error, entryId }: { error: unknown; entryId: string }): unknown {
  if (error instanceof PostNotFoundError) return new ToolInputError({ message: `web_screenshot_page: no post or page has the id or slug "${entryId}".` });
  if (error instanceof TemplatePreviewRenderError) return new ToolInputError({ message: `web_screenshot_page: ${error.message}` });
  return error;
}

/**
 * One capture's draft. The entry path holds a random token and only sets a cookie for a fixed path,
 * so the address the tool reports grants nothing. It is not single-use, because one capture can load
 * the page more than once; it ends when the capture closes the server.
 */
function createCaptureDraft() {
  const secret = () => randomBytes(32).toString("base64url");
  const entryPath = `${DRAFT_PATH}/${secret()}`;
  const cookie = `${DRAFT_COOKIE}=${secret()}`;
  let html: string | null = null;
  return {
    hold(rendered: string): string {
      html = rendered;
      return entryPath;
    },
    /** False leaves the request to the site app, which serves the draft's styles and media. */
    answer(req: IncomingMessage, res: ServerResponse): boolean {
      if (html === null) return false;
      if (req.url === entryPath) {
        res.writeHead(303, { location: DRAFT_PATH, "set-cookie": `${cookie}; Path=${DRAFT_PATH}; HttpOnly; SameSite=Strict`, "cache-control": "no-store" });
        res.end();
        return true;
      }
      if (req.url !== DRAFT_PATH || !req.headers.cookie?.split(/;\s*/).includes(cookie)) return false;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
      return true;
    },
  };
}
