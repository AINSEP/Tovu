import type { PageEntityLookup, ResolvedPageEntity } from "@jini-ai/core/contracts/site/agentic";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import { AdminApiError } from "@jini-ai/core/admin-runtime";
import { ApiError } from "@/lib/admin-http/request";
import { postsApi } from "../features/posts/posts-host-ports";
import { pagesApi } from "../features/pages/api/pages-api";
import { pageAdminHandle } from "../features/pages/rules";
import { menusApi } from "../features/menus/menus-host-ports";
import { widgetsApi } from "../features/widgets/widgets-host-ports";

/** A content read's 404 is "no such row", which navigation reports as its own refusal; any other
 *  failure (authorization, transport, server) still propagates. Both classes are real here: the
 *  host's request layer throws `ApiError`, and Jini adapters translate it to `AdminApiError`. */
async function nullOnNotFound<T>({ lookup }: { lookup: () => Promise<T> }, _optional: Record<string, never> = {}): Promise<T | null> {
  try {
    return await lookup();
  } catch (error) {
    const status = error instanceof ApiError || error instanceof AdminApiError ? error.status : undefined;
    if (status === 404) return null;
    throw error;
  }
}

/** Product lookups use the same authenticated read APIs as each editor. A missing row refuses
 * navigation; an authorization or transport error propagates. No handle suffix is constructed. */
const lookups: Readonly<Record<string, (required: { id: string }) => Promise<ResolvedPageEntity | null>>> = {
  "agent-plugin": async ({ id }, _options = {}) => {
    const { agentPlugins } = await integrationsApi.listAgentPlugins();
    const plugin = agentPlugins.find(row => row.pluginId === id);
    if (!plugin) return null;
    return { params: {}, query: { tab: plugin.enabled ? "installed" : "downloaded" }, control: { query: plugin.pluginId, role: "button", intent: "details" } };
  },
  page: async ({ id }, _options = {}) => {
    const post = await nullOnNotFound({ lookup: async () => (await pagesApi.getPage({ id })).post });
    return post ? { params: { slug: pageAdminHandle({ page: post }) } } : null;
  },
  post: async ({ id }, _options = {}) => {
    const post = await nullOnNotFound({ lookup: async () => (await postsApi.getPost({ id })).post });
    return post ? { params: { postId: post.id } } : null;
  },
  menu: async ({ id }, _options = {}) => {
    const menu = await nullOnNotFound({ lookup: async () => (await menusApi.getMenu({ id })).menu });
    return menu ? { params: { menuId: menu.id } } : null;
  },
  widget: async ({ id }, _options = {}) => {
    const widget = await nullOnNotFound({ lookup: async () => (await widgetsApi.getWidget({ id })).widget });
    return widget ? { params: { widgetId: widget.id } } : null;
  },
};

/** Entity type admission happens against the published panel before this adapter is called. */
export const lookupAdminNavigationEntity: PageEntityLookup = async ({ type, id }, _options = {}) => {
  if (!Object.hasOwn(lookups, type)) return null;
  const lookup = lookups[type];
  if (!lookup) throw new Error(`admin navigation lookup for ${type} is missing`);
  return lookup({ id });
};
