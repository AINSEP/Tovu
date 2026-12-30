import { useEffect, useState } from "react";
import { ModulePanel } from "@/integrations/jini-admin/ModulePanel";
import { AdminModulesProvider } from "@/integrations/jini-admin/AdminModulesProvider";
import { createHostAdminScope, type ModulePanelProps } from "@/integrations/jini-admin/modules.hooks";
import { formsHostPorts } from "@/integrations/jini-admin/forms-ports";
import { commentsHostPorts, createCommentsQueueScope } from "@/integrations/jini-admin/comments-ports";
import { widgetsHostPorts } from "@/integrations/jini-admin/widgets-ports";
import { redirectsHostPorts } from "@/integrations/jini-admin/redirects-ports";
import type { AdminFormsPort } from "@jini-ai/admin/forms";
import type { AdminComment } from "@jini-ai/admin/comments";
import { CommentQueueScopeProvider } from "@jini-ai/admin/comments/react";
import type { AdminWidget } from "@jini-ai/admin/widgets";

const permissions = ["admin.forms.manage", "admin.redirects.manage", "comments.read", "comments.moderate"];
const useAdminLocaleHook = () => "en";
const stamp = "2026-02-03T10:00:00.000Z";
const ids = ["north", "south"];

const form: Awaited<ReturnType<AdminFormsPort["getFormDefinition"]>> = {
  id: "north", name: "Contact", slug: "north", status: "active",
  fields: ids.map(id => ({ id, label: "Message", type: "text", required: false,
    attributes: { title: "Fixture", "aria-description": "Fixture" } })),
  notify: { enabled: false, recipients: [] },
  createdAt: stamp, updatedAt: stamp, version: 1,
};

const comments: AdminComment[] = ids.map(id => ({
  id, entryId: "fixture-entry", parentId: null, threadRootId: id, depth: 0, status: "pending",
  authorName: "Contributor", authorPrincipalId: null, authorEmail: null, authorUrl: null, authorIpHash: null,
  bodyText: "A comment on the post", spamScore: null, spamProvider: null, createdAt: stamp, updatedAt: stamp, version: 1,
}));

const widgets: AdminWidget[] = ids.map(id => ({
  id, workspaceId: "fixture", slug: id, title: "Featured", status: "active", widgetType: "html", config: {}, updatedAt: stamp, version: 1,
}));

const ports: Parameters<typeof createHostAdminScope>[1] = {
  formsPorts: { ...formsHostPorts, formsApi: { ...formsHostPorts.formsApi,
    listFormDefinitions: async () => ids.map(id => ({ ...form, id, slug: id })),
    getFormDefinition: async () => form,
    listFormProviders: async () => [],
    listFormSubmissions: async () => ({ nextCursor: null, items: ids.map(id => ({ id, formDefinitionId: form.id,
      data: {}, sourceIp: "", submittedAt: stamp })) }),
  } },
  commentsPorts: { ...commentsHostPorts, commentsApi: { ...commentsHostPorts.commentsApi,
    listCommentsQueue: async () => ({ items: comments, nextCursor: null }),
  }, commentsSession: { me: async () => ({ user: { id: "fixture", username: "editor" }, effectivePermissions: permissions }) } },
  widgetsPorts: { ...widgetsHostPorts, widgetsApi: { ...widgetsHostPorts.widgetsApi, listWidgets: async () => ({ widgets }),
    listWidgetRegions: async () => ({ regions: ids.map(regionKey => ({ regionKey, areaEntryId: regionKey, workspaceId: "fixture",
      updatedAt: stamp, placementCount: widgets.length })) }),
    getWidgetRegion: async ({ regionKey }) => ({
      area: { id: regionKey, workspaceId: "fixture", regionKey, updatedAt: stamp, version: 1 },
      placements: widgets.map(({ id, title, widgetType }) => ({ placementId: id, widgetEntryId: id, widgetTitle: title,
        widgetType, enabled: true, broken: false })),
    }),
  } },
  redirectsPorts: { ...redirectsHostPorts, redirectsApi: { ...redirectsHostPorts.redirectsApi,
    listRedirects: async () => ids.map(id => ({ id, matchType: "exact", fromPattern: `/old-${id}`, toTarget: "/current", statusCode: 301,
      status: "active", override: false, priority: 0, source: "manual", sourceEntryId: null, fromPathAtCapture: null,
      toPathAtCapture: null, createdByPrincipal: "fixture", createdByPluginId: null, createdAt: stamp, updatedAt: stamp, version: 1 })),
  } },
};

/** Mount the installed module in the host's real scope with fixture-owned list reads. */
export function RowControlModule({ moduleId, pageId, params, query }: Pick<ModulePanelProps, "moduleId" | "pageId" | "params"> & { query?: string }, _optional = {}) {
  const [runtime] = useState(() => createHostAdminScope({ permissions, useAdminLocaleHook }, ports));
  useEffect(() => () => { runtime.admin.dispose(); runtime.overlays.dispose(); }, [runtime]);
  const route = { view: null, params: {}, query: new URLSearchParams(query) };
  return <AdminModulesProvider permissions={permissions} useAdminLocaleHook={useAdminLocaleHook} useAdminModulesHook={() => runtime}>
    <CommentQueueScopeProvider scope={createCommentsQueueScope({ principalId: "fixture" })}>
      <ModulePanel moduleId={moduleId} pageId={pageId} route={route} params={params} />
    </CommentQueueScopeProvider>
  </AdminModulesProvider>;
}
