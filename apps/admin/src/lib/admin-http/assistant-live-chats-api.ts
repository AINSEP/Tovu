import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { request } from "./request";

export const assistantLiveChatsApi = {
  /** `locked`: this host keeps live chats off whatever the saved Always on setting says. */
  status: () => request<{ locked: boolean }>({ path: `/workspaces/${WORKSPACE_ID}/system/assistant-live-chats` }),
};
