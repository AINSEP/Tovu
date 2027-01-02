import { renderBreadcrumbs } from "../../../../http/site/breadcrumbs.js";
import { renderTemplateBranchIfEligible as renderTemplateBranch, renderBarePostPage, renderGenericPostPage as renderGenericPage } from "@jini-ai/cms/public-http/routes/site/pages/handlers/post";
import { renderCommentsMarkers } from "@jini-ai/cms/comments/site/public-markers";
import type { SiteChatSelection } from "../../../../http/site/site-chat-markup.js";
import type { PublicPostRecord as PostRecord } from "@jini-ai/cms/posts/post";
import type { MemberContext } from "@jini-ai/user-management/members/types";
import type { MemberAccessResolver } from "@jini-ai/user-management/members/ports";
// Keep request rendering separate from theme installation, imports, and agent tools.
import { resolveTemplateBranchChoice, isBarePageChoice } from "#src/features/theme/static-template-choice";
import type { DiscoveredTheme } from "#src/features/theme/theme";
import { postPublicPath } from "#src/platform/routing/index";
import { renderSite } from "../../../../http/site/render-site.js";
import { renderBareEntryDocument } from "../../../../http/site/bare-page.js";
import type { RouteDeps } from "#src/server/routes/types";
import { resolveAssignedTermsForRender } from "@jini-ai/cms/public-http/routes/site/pages/render-context/taxonomy";
import { resolveSiteTitleForRender, resolveSiteTimeZoneForRender } from "../render-context/site-title.js";
import { resolveWidgetsForRender, resolveHtmlEmbedsForRender } from "../render-context/widgets.js";
import type { StaticMenuMap } from "../render-context/static-menus.js";
import { resolveMediaTransformVersionsForRender, resolveMediaAssetMetadataForRender } from "../render-context/media-metadata.js";
import { buildExtraHead } from "../extra-head.js";
import { renderViaTemplate } from "../template-render.js";

function postRenderPorts({ deps }: { deps: RouteDeps }, { publicPath }: { publicPath?: string } = {}) {
  return {
    resolveSiteTitleForRender: () => resolveSiteTitleForRender(deps),
    resolveHtmlEmbedsForRender: ({ post }: { post: PostRecord }) => resolveHtmlEmbedsForRender({ deps, post }),
    resolveMediaTransformVersionsForRender: () => resolveMediaTransformVersionsForRender(deps),
    resolveMediaAssetMetadataForRender: ({ post }: { post: PostRecord }, optional: { listed?: readonly PostRecord[] } = {}) => resolveMediaAssetMetadataForRender({ deps, post }, optional),
    buildExtraHead: (required: { route: "post"; siteTitle: string; post: PostRecord }) => buildExtraHead({ deps, ...required }, { publicPath }),
  };
}

export async function renderTemplateBranchIfEligible({ deps, theme, post, staticMenus, siteAssistantEnabled }: { deps: RouteDeps; /* `null` when the operator turned the theme off — see the early return at the top of the body. */ theme: DiscoveredTheme | null; post: PostRecord; staticMenus: StaticMenuMap | undefined; siteAssistantEnabled: SiteChatSelection }, { postPreviewsAccess }: { /* Post-previews marker (2026-09-03) — threaded straight through to `renderViaTemplate`'s own identically-shaped parameter; see that function's doc for the full rationale. */ postPreviewsAccess?: { resolver: MemberAccessResolver; context: MemberContext } } = {}): Promise<string | undefined> {
  const html = await renderTemplateBranch({ post, theme, isBarePageChoice,
    renderBarePostPage: ({ post }) => renderBarePostPage({ post, deps: {
      ...postRenderPorts({ deps }),
      resolveWidgetsForRender: ({ theme }, optional) => resolveWidgetsForRender({ deps, theme }, optional),
      get documentAssets() { return deps.documentAssets; },
      renderBareEntryDocument,
    } }),
    resolveTemplateBranchChoice: ({ post }) => resolveTemplateBranchChoice({ theme: theme!, post }),
    buildExtraHead: async ({ post }) => buildExtraHead({ deps, route: "post", siteTitle: await resolveSiteTitleForRender(deps), post }),
    renderViaTemplate: ({ post }, optional) => renderViaTemplate({ deps, theme: theme!, post, staticMenus }, { ...optional, siteAssistantEnabled, postPreviewsAccess }),
  });
  return html === undefined ? undefined : renderBreadcrumbs({ deps, post, html });
}

export async function renderGenericPostPage({ deps, theme, post, posts, siteAssistantEnabled }: { deps: RouteDeps; /* `null` when the operator turned the theme off — `renderSite` renders the page unstyled. */ theme: DiscoveredTheme | null; post: PostRecord; posts: PostRecord[]; siteAssistantEnabled: SiteChatSelection }, { publicPath }: { /* Set for a collection entry, which does not live at `/slug`. */ publicPath?: string } = {}): Promise<string> {
  const html = await renderGenericPage({ deps: {
    ...postRenderPorts({ deps }, { publicPath }),
    resolveWidgetsForRender: ({ post }) => resolveWidgetsForRender({ deps, theme }, { post }),
    resolveAssignedTermsForRender: ({ post }) => resolveAssignedTermsForRender({ deps, post }),
    resolveSiteTimeZoneForRender: () => resolveSiteTimeZoneForRender(deps),
    get documentAssets() { return deps.documentAssets; },
    renderCommentsMarkers: ({ html }) => renderCommentsMarkers({ html, providers: deps.commentsProviders, siteId: deps.workspaceId,
      entry: { id: post.id, slug: post.slug, title: post.title, status: post.status, canonicalUrl: publicPath ?? postPublicPath({ slug: post.slug }) },
    }, { cursor: deps.commentsCursor, scripts: ({ scripts }) => deps.declaredScripts?.push(...scripts) }),
    renderSite: (required) => renderSite({ ...required, theme }),
  }, post, posts, siteAssistantEnabled });
  return renderBreadcrumbs({ deps, post, html, publicPath });
}
