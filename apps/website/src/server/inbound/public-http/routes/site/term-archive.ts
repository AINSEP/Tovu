import { resolveWorkspaceOrigin, toAbsoluteUrl } from "@jini-ai/cms/seo";
import { escapeHtml } from "@jini-ai/core/text";
import { resolveActiveTheme } from "#src/features/theme/active-theme";
import { renderBreadcrumbs } from "#src/features/theme/breadcrumbs";
import { publicContent } from "#src/features/seo/public-content";
import { asyncRoute } from "#src/platform/express/async-route";
import { postPublicPath } from "#src/platform/routing/index";
import type { RouteDeps, RouteRegistrar } from "#src/server/routes/types";
import { bindPageRouteContext } from "./pages/render-context/member-access.js";
import { resolvePerVisitorResponse, sendPublicPage } from "./pages/response.js";

const pageSize = 10;
const escape = (text: string) => escapeHtml({ text });

async function findTerm(deps: RouteDeps, kind: string, id: string) {
  if (kind !== "category" && kind !== "tag") return null;
  const term = await deps.termRepo.findByIdFull({ id });
  if (term?.status !== "active") return null;
  const taxonomy = await deps.taxonomyRepo.findById({ id: term.taxonomyId });
  return taxonomy?.hierarchical === (kind === "category") ? term : null;
}

async function termPosts(deps: RouteDeps, termId: string) {
  const posts = await publicContent(deps);
  const matches = [];
  const assignments = deps.entryTermReadRepo ?? deps.entryTermRepo;
  for (const post of posts) {
    if (post.kind !== "post") continue;
    const terms = await assignments.listForContent({ contentType: post.kind, contentId: post.id });
    if (terms.some(term => term.termId === termId)) matches.push(post);
  }
  return matches.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

function archiveBody(posts: Awaited<ReturnType<typeof termPosts>>, page: number, path: string) {
  const start = (page - 1) * pageSize;
  const list = posts.slice(start, start + pageSize).map(post =>
    `<li><a href="${escape(postPublicPath({ slug: post.slug }))}">${escape(post.title)}</a></li>`).join("");
  const prev = page > 1 ? `<a rel="prev" href="${path}${page === 2 ? "" : "?page=" + (page - 1)}">Previous</a>` : "";
  const next = posts.length > start + pageSize ? `<a rel="next" href="${path}?page=${page + 1}">Next</a>` : "";
  return { posts: list ? `<ul>${list}</ul>` : "<p>No posts yet.</p>", pagination: [prev, next].join(" ") };
}

export async function termArchive({ deps, kind, id, page, template }: {
  deps: RouteDeps; kind: string; id: string; page: number; template?: string;
}) {
  if (!Number.isSafeInteger(page) || page < 1) return null;
  const term = await findTerm(deps, kind, id);
  if (!term) return null;
  const posts = await termPosts(deps, id);
  if (page > Math.max(1, Math.ceil(posts.length / pageSize))) return null;
  const path = `/archive/${kind}/${encodeURIComponent(id)}`;
  const publicPath = page === 1 ? path : path + "?page=" + page;
  const origin = await resolveWorkspaceOrigin({ workspaceId: deps.workspaceId, originRegistry: deps.originRegistry, runtimeMode: deps.seoDeps.runtimeMode });
  const canonical = escape(toAbsoluteUrl({ origin, path: publicPath }));
  const title = escape(term.name) + (page > 1 ? " — Page " + page : "");
  const description = `Posts filed under ${title}.`;
  const parts: Record<string, string> = { title, description, ...archiveBody(posts, page, path) };
  const source = template ?? "<main><h1>{{title}}</h1><p>{{description}}</p>{{posts}}{{pagination}}</main>";
  const body = source.replace(/\{\{(title|description|posts|pagination)\}\}/g, (_, key: string) => parts[key]);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><meta name="description" content="${description}"><link rel="canonical" href="${canonical}"></head><body>${body}</body></html>`;
  return renderBreadcrumbs({ deps, html, publicPath, post: { id, title: term.name, kind } });
}

export const registerTermArchive: RouteRegistrar = ({ app, deps }) => {
  app.get("/archive/:kind/:id", asyncRoute({ handler: async (req, res, next) => {
    const kind = String(req.params.kind);
    if (kind !== "category" && kind !== "tag") return next();
    const activeThemeId = await bindPageRouteContext({ deps, req, res }).resolveRenderThemeId();
    const theme = resolveActiveTheme({ deps, activeThemeId });
    const raw = req.query.page ?? "1";
    const page = typeof raw === "string" && /^[1-9]\d*$/.test(raw) ? Number(raw) : 0;
    const html = await termArchive({ deps, kind, id: String(req.params.id), page,
      template: theme && typeof theme === "object" ? theme.partials["term-archive"] : undefined });
    if (html === null) { res.sendStatus(404); return; }
    await sendPublicPage({ req, res, deps, html, perVisitor: resolvePerVisitorResponse({ req, res }) });
  } }));
};
