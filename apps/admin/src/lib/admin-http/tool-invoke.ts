import type { requestOnce } from "./request";

export interface AdminToolInvoke {
  <Output>(required: { toolId: "redirects_create" | "redirects_update" | "settings.local_access.get" | "settings.local_access.set"; input: object }, optional?: Record<string, never>): Promise<Output>;
}

/** Use the session transport once. A lost response doesn't mean the edit didn't commit. */
export function createAdminToolInvoke({ request, workspaceId }: {
  request: typeof requestOnce; workspaceId: string;
}, _optional = {}): AdminToolInvoke {
  return async function invoke<Output>({ toolId, input }: Parameters<AdminToolInvoke>[0], _optional = {}): Promise<Output> {
    const reply = await request<{ data: Output }>({
      path: `/workspaces/${encodeURIComponent(workspaceId)}/tools/call`,
      init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ toolId, input }) },
    }, { requireJson: true });
    return reply.data;
  };
}
