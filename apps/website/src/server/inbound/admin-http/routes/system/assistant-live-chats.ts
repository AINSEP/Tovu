import { defineJsonRoute, ok, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { warmClaudeEnabled } from "#src/server/inbound/assistant/agent-daemon-scope-runtime";
import type { RouteDeps } from "#src/server/routes/types";

/** `GET .../system/assistant-live-chats`: whether this host keeps live chats off whatever the saved
 * Always on setting says (a hosted site, or `TOVU_WARM_CLAUDE=0`), so the admin can lock that switch. */
const assistantLiveChatsRoute = defineJsonRoute<object, { locked: boolean }, unknown, OperatorPrincipalRecord>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/system/assistant-live-chats",
  parse: () => ok({ value: {} }),
  handle: async ({ authorize }) => {
    if (!authorize) throw new Error("assistant-live-chats route has no authorizer");
    await authorize({ permission: "system.read", entityType: "assistant" });
    return ok({ value: { locked: !warmClaudeEnabled({ env: process.env }) } });
  },
});

export function registerAdminAssistantLiveChatsRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: Pick<RouteDeps, "workspaceId" | "authorize"> }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: assistantLiveChatsRoute, deps: { workspaceId: deps.workspaceId, authorize: deps.authorize } },
    { authorization: "direct", failure: { operation: "routes/system/assistant-live-chats", code: "INTERNAL_ERROR" } });
}
