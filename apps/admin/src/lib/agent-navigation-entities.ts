import type { PageEntityLookup, ResolvedPageEntity } from "@jini-ai/core/contracts/site/agentic";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import { postsApi } from "../features/posts/posts-host-ports";
import { pagesApi } from "../features/pages/api/pages-api";
import { mediaApi } from "../features/media/api/media-api";
import { menusApi } from "../features/menus/menus-host-ports";
import { widgetsApi } from "../features/widgets/widgets-host-ports";
import { collectionsApi } from "../features/collections/collections-host-ports";
import { emailApi } from "../features/email/email-api";
import { formsHostPorts } from "../integrations/jini-admin/forms-ports";
import { widgetsHostPorts } from "../integrations/jini-admin/widgets-ports";
import { ApiError } from "./admin-http/request";

/** A single-record read answers a deleted record with 404: that is "not found", not a failure. */
async function unlessMissing<T>({ read }: { read: Promise<T> }): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** Both form tabs are addressed by the form's own id, so they share the editor's read. */
async function formRoute({ id }: { id: string }): Promise<ResolvedPageEntity | null> {
  const form = await unlessMissing({ read: formsHostPorts.formsApi.getFormDefinition({ id }) });
  return form ? { params: { formId: form.id } } : null;
}

/** The lookup carries only the entry id, so the collection in the route is read from the entry
 * itself. A row whose type is not a collection (no editor can open it) is not a destination. */
async function collectionEntryRoute({ id }: { id: string }): Promise<ResolvedPageEntity | null> {
  const [{ items: entries }, { items: types }] = await Promise.all([collectionsApi.listEntries(), collectionsApi.listContentTypes()]);
  const entry = entries.find(row => row.id === id);
  if (!entry || !types.some(type => type.key === entry.type)) return null;
  return { params: { contentTypeKey: entry.type, entryId: entry.id } };
}

/** Product lookups use the same authenticated read APIs as each editor. A missing row refuses
 * navigation; an authorization or transport error propagates. No handle suffix is constructed. */
const lookups: Readonly<Record<string, (required: { id: string }) => Promise<ResolvedPageEntity | null>>> = {
  "agent-plugin": async ({ id }, _options = {}) => {
    const { agentPlugins } = await integrationsApi.listAgentPlugins();
    const plugin = agentPlugins.find(row => row.pluginId === id);
    if (!plugin) return null;
    return { params: {}, query: { tab: "installed" }, control: { query: plugin.pluginId, role: "button", intent: "details" } };
  },
  "media-asset": async ({ id }, _options = {}) => {
    const grid = await unlessMissing({
      read: mediaApi.listMediaGrid({ tab: "all", orderBy: "created" }, { itemId: id }),
    });
    const asset = grid?.media.find(row => row.id === id);
    return asset ? { params: {}, query: { id: asset.id } } : null;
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
  form: formRoute,
  "form-submissions": formRoute,
  "collection-type": async ({ id }, _options = {}) => {
    const { items } = await collectionsApi.listContentTypes();
    const type = items.find(row => row.key === id);
    return type ? { params: { contentTypeKey: type.key } } : null;
  },
  "collection-entry": collectionEntryRoute,
  "widget-region": async ({ id }, _options = {}) => {
    const region = await unlessMissing({ read: widgetsHostPorts.widgetsApi.getWidgetRegion({ regionKey: id }) });
    return region ? { params: { regionKey: id } } : null;
  },
  "webhook-subscription": async ({ id }, _options = {}) => {
    const { subscriptions } = await integrationsApi.listIntegrationSubscriptions();
    const subscription = subscriptions.find(row => row.id === id);
    return subscription ? { params: { subscriptionId: subscription.id } } : null;
  },
  "email-template": async ({ id }, _options = {}) => {
    const template = await unlessMissing({ read: emailApi.getTemplate({ id }) });
    return template ? { params: { templateId: template.id } } : null;
  },
};

/** Entity type admission happens against the published panel before this adapter is called. */
export const lookupAdminNavigationEntity: PageEntityLookup = async ({ type, id }, _options = {}) => {
  if (!Object.hasOwn(lookups, type)) return null;
  const lookup = lookups[type];
  if (!lookup) throw new Error(`admin navigation lookup for ${type} is missing`);
  return lookup({ id });
};
