import type { PageEntityLookup, ResolvedPageEntity } from "@jini-ai/core/contracts/site/agentic";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import { postsApi } from "../features/posts/posts-host-ports";
import { pagesApi } from "../features/pages/api/pages-api";
import { menusApi } from "../features/menus/menus-host-ports";
import { widgetsApi } from "../features/widgets/widgets-host-ports";
import { mediaApi } from "../features/media/api/media-api";

/** Product lookups use the same authenticated read APIs as each editor. A missing row refuses
 * navigation; an authorization or transport error propagates. No handle suffix is constructed. */
const lookups: Readonly<Record<string, (required: { id: string }) => Promise<ResolvedPageEntity | null>>> = {
  "agent-plugin": async ({ id }, _options = {}) => {
    const { agentPlugins } = await integrationsApi.listAgentPlugins();
    const plugin = agentPlugins.find(row => row.pluginId === id);
    if (!plugin) return null;
    return { params: {}, query: { tab: plugin.enabled ? "installed" : "downloaded" }, control: { query: plugin.pluginId, role: "button", intent: "details" } };
  },
  // The Media screen's exact-asset read; it answers only for an asset that is not in the trash.
  media: async ({ id }, _options = {}) => {
    const { media } = await mediaApi.listMediaGrid({ tab: "all", orderBy: "created" }, { itemId: id });
    return media.length ? { params: {}, query: { id } } : null;
  },
  page: async ({ id }, _options = {}) => {
    const { post } = await pagesApi.getPage({ id });
    return { params: { slug: post.slug } };
  },
  post: async ({ id }, _options = {}) => {
    const { post } = await postsApi.getPost({ id });
    return { params: { postId: post.id } };
  },
  menu: async ({ id }, _options = {}) => {
    const { menu } = await menusApi.getMenu({ id });
    return { params: { menuId: menu.id } };
  },
  widget: async ({ id }, _options = {}) => {
    const { widget } = await widgetsApi.getWidget({ id });
    return { params: { widgetId: widget.id } };
  },
};

/** Entity type admission happens against the published panel before this adapter is called. */
export const lookupAdminNavigationEntity: PageEntityLookup = async ({ type, id }, _options = {}) => {
  if (!Object.hasOwn(lookups, type)) return null;
  const lookup = lookups[type];
  if (!lookup) throw new Error(`admin navigation lookup for ${type} is missing`);
  return lookup({ id });
};
