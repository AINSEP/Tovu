import { resolveWorkspaceOrigin, toAbsoluteUrl } from "@jini-ai/cms/seo";
import { escapeHtml } from "@jini-ai/core/text";
import { resolveActiveTheme } from "#src/features/theme/active-theme";
import { renderBreadcrumbs } from "#src/features/theme/breadcrumbs";
import { archivePosts, archivePageSize } from "#src/features/taxonomy/archive-posts";
import type { DiscoveredTheme } from "#src/features/theme/theme";
import { renderSite } from "../../http/site/render-site.js";
import { resolveSiteTitleForRender } from "./pages/render-context/site-title.js";
import { resolveWidgetsForRender } from "./pages/render-context/widgets.js";
import { asyncRoute } from "#src/platform/express/async-route";
import { postPublicPath } from "#src/platform/routing/index";
import type { RouteDeps, RouteRegistrar } from "#src/server/routes/types";
import { bindPageRouteContext } from "./pages/render-context/member-access.js";
import { resolvePerVisitorResponse, sendPublicPage } from "./pages/response.js";

const escape = (text: string) => escapeHtml({ text });

async function findTerm(deps: RouteDeps, kind: string, id: string) {
  if (kind !== "category" && kind !== "tag") return null;
  const term = await deps.termRepo.findByIdFull({ id });
  if (term?.status !== "active") return null;
  const taxonomy = await deps.taxonomyRepo.findById({ id: term.taxonomyId });
  return taxonomy?.hierarchical === (kind === "category") ? term : null;
}

function archiveBody(posts: Awaited<ReturnType<typeof archivePosts>>, page: number, path: string) {
  const list = posts.slice(0, archivePageSize).map(post =>
    `<li><a href="${escape(postPublicPath({ slug: post.slug }))}">${escape(post.title)}</a></li>`).join("");
  const links = [];
  if (page > 1) links.push({ rel: "prev", href: page === 2 ? path : path + "?page=" + (page - 1), label: "Previous" });
  if (posts.length > archivePageSize) links.push({ rel: "next", href: path + "?page=" + (page + 1), label: "Next" });
  const head = links.map(({ rel, href }) => `<link rel="${rel}" href="${escape(href)}">`).join("");
  const pagination = links.map(({ rel, href, label }) => `<a rel="${rel}" href="${escape(href)}">${label}</a>`).join(" ");
  return { head, posts: list ? `<ul>${list}</ul>` : "<p>No posts yet.</p>", pagination };
}

export async function termArchive({ deps, kind, id, page, template, theme = null }: {
  deps: RouteDeps; kind: string; id: string; page: number; template?: string; theme?: DiscoveredTheme | null;
}) {
  if (!Number.isSafeInteger(page * archivePageSize) || page < 1) return null;
  const term = await findTerm(deps, kind, id);
  if (!term) return null;
  const posts = await archivePosts(deps, id, page);
  if (page > 1 && posts.length === 0) return null;
  const path = `/archive/${kind}/${encodeURIComponent(id)}`;
  const publicPath = page === 1 ? path : path + "?page=" + page;
  const origin = await resolveWorkspaceOrigin({ workspaceId: deps.workspaceId, originRegistry: deps.originRegistry, runtimeMode: deps.seoDeps.runtimeMode });
  const canonical = escape(toAbsoluteUrl({ origin, path: publicPath }));
  const label = term.name + (page > 1 ? " — Page " + page : "");
  const title = escape(label);
  const description = `Posts filed under ${title}.`;
  const { head, ...listing } = archiveBody(posts, page, path);
  const parts: Record<string, string> = { title, description, ...listing };
  const source = template ?? "<main><h1>{{title}}</h1><p>{{description}}</p>{{posts}}{{pagination}}</main>";
  const body = source.replace(/\{\{(title|description|posts|pagination)\}\}/g, (_, key: string) => parts[key]);
  const extraHead = `<title>${title}</title><meta name="description" content="${description}"><link rel="canonical" href="${canonical}">${head}`;
  const html = await renderSite({
    route: "post", theme, siteTitle: await resolveSiteTitleForRender(deps), posts: [], extraHead,
    widgets: await resolveWidgetsForRender({ deps, theme }), renderAssets: deps.documentAssets,
    // Post templates consume the HTML slot. The built-in fallback needs no post byline or date.
    entryBody: body,
    post: { id, title: label, workspaceId: deps.workspaceId, slug: id, kind: "page", status: "published",
      updatedAt: term.updatedAt, version: term.version, bodyFormat: "html", bodyHtml: body, bodyJson: {} },
  });
  return renderBreadcrumbs({ deps, html, publicPath, post: { id, title: term.name, kind } });
}

export const registerTermArchive: RouteRegistrar = ({ app, deps }) => {
  app.get("/archive/:kind/:id", asyncRoute({ handler: async (req, res, next) => {
    const kind = String(req.params.kind);
    if (kind !== "category" && kind !== "tag") return next();
    const activeThemeId = await bindPageRouteContext({ deps, req, res }).resolveRenderThemeId();
    const resolved = resolveActiveTheme({ deps, activeThemeId });
    const theme = typeof resolved === "object" ? resolved : null;
    const raw = req.query.page ?? "1";
    const page = typeof raw === "string" && /^[1-9]\d*$/.test(raw) ? Number(raw) : 0;
    const html = await termArchive({ deps, kind, id: String(req.params.id), page,
      theme, template: theme?.partials["term-archive"] });
    if (html === null) return next();
    await sendPublicPage({ req, res, deps, html, perVisitor: resolvePerVisitorResponse({ req, res }) });
  } }));
};
