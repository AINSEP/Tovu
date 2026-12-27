import type { requestOnce } from "./request";

type OperatorWriteId = "plugins_uninstall" | "theme_write_file";
type ToolId = "redirects_create" | "redirects_update" | "settings.local_access.get" | "settings.local_access.set" | OperatorWriteId;
type ToolCall = { toolId: ToolId; input: object };
export interface AdminToolInvoke {
  <Output>(required: ToolCall, optional?: Record<string, never>): Promise<Output>;
}

/** Use the session transport once. A lost response doesn't mean the edit didn't commit. */
export function createAdminToolInvoke({ request, workspaceId }: {
  request: typeof requestOnce; workspaceId: string;
}, _optional = {}): AdminToolInvoke {
  return async function invoke<Output>({ toolId, input }: ToolCall, _optional = {}): Promise<Output> {
    const reply = await request<Output | { data: Output }>({
      path: `/workspaces/${encodeURIComponent(workspaceId)}/tools/call`,
      init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ toolId, input }) },
    }, { requireJson: true });
    // These two operator handlers retain the response format of their existing HTTP routes.
    if (toolId === "plugins_uninstall" || toolId === "theme_write_file") return reply as Output;
    return (reply as { data: Output }).data;
  };
}
