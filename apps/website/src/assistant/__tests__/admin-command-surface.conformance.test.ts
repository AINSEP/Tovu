import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { assertCommandSurface } from "@jini-ai/mcp/testing";
import { META_TOOLS } from "@jini-ai/mcp";
import { createAssistantByokModule } from "#src/server/runtime/composition/modules/assistant-byok";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

test("full admin registry conforms to Jini's command surface without quarantined commands", async () => {
  const deps = createRouteDeps();
  const principal = { id: (await deps.ownerPrincipalId) ?? "conformance-owner" };
  const run = { id: "admin-command-conformance" };
  const { toolSurface: surface } = createAssistantByokModule({ routeDeps: deps, reporter: testToolReporter() });
  const call = (request: { name: string; input?: Record<string, unknown> }) =>
    surface.executeTool({ principal, run, call: { name: request.name, input: request.input } });

  await assertCommandSurface({ tools: surface.providerTools.map(({ id }) => ({ name: id })), call });
  const descriptors = await surface.daemonCalls.listToolsFor({ principalId: principal.id });
  const commands = descriptors.filter(({ metadata }) => metadata?.callerScope !== "host-only");
  assert.ok(commands.some(({ id }) => id === "content_read.workspace"));
  assert.ok(commands.some(({ id }) => id === "content_post_create"));
  const quarantined = commands.flatMap(({ id, unavailableReason }) => unavailableReason ? [{ id, reason: unavailableReason }] : []);
  assert.deepEqual(quarantined, [], `${quarantined.length} quarantined admin commands`);

  for (const { id } of commands) {
    const described = await call({ name: META_TOOLS.describe, input: { id } });
    assert.equal(described.isError, undefined, `describe_tool could not resolve ${id}`);
    assert.equal(typeof described.content, "string");
    const definition = JSON.parse(described.content as string);
    assert.equal(definition.callAs, "gateway", `${id} is not callable`);
    assert.equal(definition.unavailableReason, undefined, id);
  }
});
