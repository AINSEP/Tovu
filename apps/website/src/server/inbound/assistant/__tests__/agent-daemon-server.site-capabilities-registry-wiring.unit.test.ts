import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { createAssistantByokModule } from "#src/server/runtime/composition/modules/assistant-byok";
import { ALL_CHAT_DELETE_TOOLS } from "#src/assistant/permanent-delete-tool-gate";
import { LOCAL_ACCESS_TOOL_IDS } from "#src/contracts/core/tool-metadata/local-access";
import { toolSearchAliasTargets } from "@jini-ai/registry/tool-catalog-builder";
import { statementsFor, daemonSource, daemonManifest, daemonInitializer } from "./helpers/daemon-source.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

type Capabilities = { sections: { tools: { status: string; data: { total: number; domains: { tools: { id: string }[] }[] } } } };

/** The server's single live registry now owns capability reporting and per-call delete policy. */
test("site capabilities read the server registry while the daemon carries only its descriptor view", () => {
  assert.equal(daemonInitializer("visibleRegistry", statementsFor("agent-daemon-scope-tools.ts", "createScopeToolRegistry")).getText(daemonInitializer("visibleRegistry", statementsFor("agent-daemon-scope-tools.ts", "createScopeToolRegistry")).getSourceFile()), "siteTools.registry");
  const code = [...daemonManifest.values()].flatMap(bodies => bodies.get("<file>") ?? []).map(statement => statement.getText(statement.getSourceFile())).join("\n");
  assert.equal(code.includes("buildAssistantToolRegistrations"), false);
});

test("the server's actual catalog reader exposes a late tool and applies the daemon caller's delete grant", async () => {
  const deps = createRouteDeps();
  await deps.identityReady;
  const owner = { id: await deps.ownerPrincipalId };
  const { toolSurface } = createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps });
  await toolSurface.ready;
  toolSurface.registry.register({ descriptor: { id: "audit_distinctive_late_tool", description: "Distinctive late registration" },
    policy: { authorize: () => "allow" }, handler: async () => ({}) });
  const call = { principal: owner, run: { id: "audit-run" }, toolId: "site_describe_capabilities", input: { sections: ["tools"] } };
  const result = await toolSurface.executor.execute(call);
  assert.equal(result.status, "completed");
  const tools = (result.output as Capabilities).sections.tools;
  assert.equal(tools.status, "ok");
  const ids = tools.data.domains.flatMap(domain => domain.tools.map(tool => tool.id));
  assert.ok(ids.includes("audit_distinctive_late_tool"));
  // The overview lists each action once: Jini folds a canonical tool's `search.aliases` (e.g. the old
  // per-status comment tools into comments_moderate_comment) into it, and the host keeps the local
  // access switches out of the assistant's view. Everything else the registry holds must be listed.
  const registered = toolSurface.registry.list({});
  const folded = toolSearchAliasTargets(registered);
  assert.ok(folded.has("taxonomy_assign_terms"), "folded aliases stay registered, so describe and execute still reach them");
  const expectedIds = registered.map(tool => tool.id).filter(id => !folded.has(id) && !LOCAL_ACCESS_TOOL_IDS.has(id));
  assert.deepEqual([...ids].sort(), expectedIds.sort());
  for (const toolId of ALL_CHAT_DELETE_TOOLS.allowedToolIds) assert.equal(ids.includes(toolId), false, `${toolId} stays hidden without a fresh grant`);
  const ownerResult = await toolSurface.daemonCalls.executor.execute(call);
  assert.equal(ownerResult.status, "completed");
  const ownerIds = (ownerResult.output as Capabilities).sections.tools.data.domains.flatMap(domain => domain.tools.map(tool => tool.id));
  for (const toolId of ALL_CHAT_DELETE_TOOLS.allowedToolIds) assert.ok(ownerIds.includes(toolId), `${toolId} is visible in the authenticated owner's call`);
});
