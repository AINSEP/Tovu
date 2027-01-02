import { escapeHtml } from "@jini-ai/core/text";
import { resolveWorkspaceOrigin, toAbsoluteUrl } from "@jini-ai/cms/seo";
import { urlFor } from "#src/platform/routing/index";

type BreadcrumbDeps = Pick<Parameters<typeof resolveWorkspaceOrigin>[0], "workspaceId" | "originRegistry"> & { seoDeps: { runtimeMode: string } } & Parameters<typeof urlFor>[0]["deps"];
const marker = "<!--tovu:breadcrumbs-->";

/** Themes opt in with a comment. Resolve just once for both the links and JSON-LD. */
export async function renderBreadcrumbs({ deps, html, post, publicPath }: {
  deps: BreadcrumbDeps;
  html: string;
  post: { id: string; kind: string; title: string };
  publicPath?: string;
}) {
  if (!html.includes(marker)) return html;
  const { workspaceId, originRegistry } = deps;
  const origin = await resolveWorkspaceOrigin({ workspaceId, originRegistry, runtimeMode: deps.seoDeps.runtimeMode });
  const ctx = { workspaceId, originOverride: toAbsoluteUrl({ origin, path: "/" }) };
  const current = await urlFor({ deps, ctx, target: publicPath
    ? { kind: "url", href: publicPath }
    : { kind: "entryRef", entryId: post.id, contentType: post.kind } });
  const home = await urlFor({ deps, ctx, target: { kind: "url", href: "/" } });
  if (!current || !home) return html.replaceAll(marker, "");
  const trail = [{ name: post.title, item: current.canonicalUrl }];
  if (current.path !== home.path) trail.unshift({ name: "Home", item: home.canonicalUrl });
  const itemListElement = trail.map((entry, index) => ({ "@type": "ListItem", position: index + 1, ...entry }));
  const json = JSON.stringify({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement }).replaceAll("<", "\\u003c");
  const links = trail.map(({ name, item }, index) => {
    const label = escapeHtml({ text: name });
    return index === trail.length - 1 ? `<li aria-current="page">${label}</li>` : `<li><a href="${escapeHtml({ text: item })}">${label}</a></li>`;
  });
  return html.replace(marker, () => `<nav aria-label="Breadcrumb"><ol>${links.join("")}</ol></nav><script type="application/ld+json">${json}</script>`).replaceAll(marker, "");
}
