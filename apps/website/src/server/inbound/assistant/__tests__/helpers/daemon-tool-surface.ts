import assert from "node:assert/strict";
import { createToolRegistry, type ToolRegistry } from "@jini-ai/core";

import { createAssistantByokModule } from "#src/server/runtime/composition/modules/assistant-byok";
import { createDaemonSiteTools } from "../../agent-daemon-site-tools.js";
import { statementsFor, daemonInitializer, evaluateDaemonExpression } from "./daemon-source.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

/** Build the actual daemon adapter over the real server composition. Only HTTP transport is
 * injected: the daemon must discover server-owned descriptors without registering handlers.
 * Return a detached descriptor view and dispose the principal's native search index immediately.
 * The server filters discovery per principal, so owner-only controls appear only when the caller
 * supplies the Desktop host and asks as the owner. The view is a signed-in admin chat's.
 */
export async function buildDaemonToolSurface(
  routeDeps: Parameters<typeof createAssistantByokModule>[0]["routeDeps"],
  { localAccess, principalId = "catalog-fixture" }: {
    localAccess?: NonNullable<Parameters<typeof createAssistantByokModule>[1]>["localAccess"];
    principalId?: string;
  } = {},
): Promise<Pick<ToolRegistry, "list" | "has">> {
  const server = createAssistantByokModule({ reporter: testToolReporter(), routeDeps }, localAccess ? { localAccess } : {});
  await server.toolSurface.ready;
  const registry = createToolRegistry({});
  const host = evaluateDaemonExpression<ReturnType<typeof createDaemonSiteTools>>(daemonInitializer("siteTools", statementsFor("agent-daemon-scope-tools.ts", "createScopeToolRegistry")), {
    contextFor: () => ({}), routeDeps, registry, env: { TOVU_SITE_LISTENER_ORIGIN: "https://fixture.invalid" }, siteToolToken: "fixture",
    createDaemonSiteTools: (required: Parameters<typeof createDaemonSiteTools>[0]) => createDaemonSiteTools(required, {
      fetch: async url => {
        assert.equal(new URL(String(url)).pathname, "/internal/tool-catalog");
        return Response.json({ tools: await server.toolSurface.daemonCalls.listToolsFor({ principalId, adminSessionChat: true }) });
      },
    }),
  });
  await host.start({ runId: "catalog-fixture", principalId });
  try {
    const tools = host.withRun({ runId: "catalog-fixture", fn: () => host.registry.list({}) });
    assert.deepEqual(registry.list({}), [], "remote descriptors must never become executable registrations");
    return { list: () => tools, has: ({ toolId }) => tools.some(tool => tool.id === toolId) };
  } finally { host.finish({ runId: "catalog-fixture" }); }
}
