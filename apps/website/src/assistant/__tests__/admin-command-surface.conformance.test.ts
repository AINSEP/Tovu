import { toolDiscoveryMetadata, type ToolDescriptor } from "@jini-ai/core";
import { adminSessionPrincipal, hasAdminSessionChat } from "../admin-session-tools.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { assertCommandSurface } from "@jini-ai/mcp/testing";
import { META_TOOLS } from "@jini-ai/mcp";
import { createAssistantByokModule } from "#src/server/runtime/composition/modules/assistant-byok";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { ROUTINE_TOOL_COPY, type RoutineToolHost } from "#src/features/routines/routine-tool-registrations";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

// First-party commands in the isolated site fixture, including enabled routines and no external MCP servers.
// The published catalog and the host contributions include 393 commands, including subscriber import.
// That earlier count preceded the admin parity commands pinned below.
const ADMIN_PARITY_COMMANDS = [
  "plugins_get_preview_status", "deployment_list_publish_destinations", "assistant_set_execution_provider_settings",
  "assistant_set_visitor_provider_settings", "publish_backstop_status", "publish_backstop_get_run", "publish_backstop_plan",
  "publish_backstop_send", "publish_backstop_undo", "theme_restore_original_release",
  "assistant_detect_execution_agents", "assistant_test_execution_agent",
  "content_autosave_read", "content_autosave_write", "content_autosave_clear", "assistant_clear_visitor_credential", "assistant_clear_execution_credential",
  "publish_content_rename_peer", "publish_content_delete_peer", "assistant_chat_create", "assistant_chat_update", "assistant_chat_delete",
  "assistant_chats_cleanup_preview", "assistant_chats_cleanup", "assistant_chats_delete_selected",
  "system_ensure_site_key", "system_preview_site_key_reset",
  "publish_content_create_peer", "publish_content_rotate_peer_key", "assistant_list_saved_provider_models", "settings_write_definition",
] as const;
const ADDITIONAL_COMMANDS = ["analytics_list_stale_pages", "assistant_chat_fork", "integrations_list_events", "theme_plan_bundle"] as const;
const EXPECTED_ADMIN_COMMANDS = 426 + ADDITIONAL_COMMANDS.length;
// Offered only to a signed-in admin chat.
const SESSION_COMMANDS = ["identity_api_key_create_principal", "identity_api_key_list", "identity_api_key_revoke", "identity_policy_add_permission"];

async function composedCommands() {
  const deps = createRouteDeps();
  const principal = { id: (await deps.ownerPrincipalId) ?? "conformance-owner" };
  const run = { id: "admin-command-conformance" };
  // The production module installs the complete manifest, including admin parity and the
  // conditional routine contributor when its serving-site host is present.
  const unexpected = async (): Promise<never> => { throw new Error("Conformance does not execute routine commands"); };
  const routines: RoutineToolHost = {
    commands: { list: unexpected, get: unexpected, create: unexpected, setEnabled: unexpected, delete: unexpected },
    validateSchedule: () => { throw new Error("Conformance does not validate routine schedules"); },
    resolveOwnerActor: async ({ principalId }) => principalId === principal.id ? { principalId, workspaceId: deps.workspaceId } : null,
    availability: () => "ready",
    copy: ROUTINE_TOOL_COPY,
  };
  const { toolSurface: surface } = createAssistantByokModule({ routeDeps: deps, reporter: testToolReporter() }, { routines });
  return { surface, principal, run };
}

test("full admin registry conforms to Jini's command surface without quarantined commands", async () => {
  const { surface, principal, run } = await composedCommands();
  const call = (request: { name: string; input?: Record<string, unknown> }) =>
    surface.executeTool({ principal, run, call: { name: request.name, input: request.input } });

  await assertCommandSurface({ tools: surface.providerTools.map(({ id }) => ({ name: id })), call });
  const descriptors = await surface.daemonCalls.listToolsFor({ principalId: principal.id });
  const commands = descriptors.filter(({ metadata }) => metadata?.callerScope !== "host-only");
  assert.ok(commands.some(({ id }) => id === "content_read.workspace"));
  assert.ok(commands.some(({ id }) => id === "content_post_create"));
  assert.ok(commands.some(({ id }) => id === "theme_restore_held_back"));
  assert.ok(commands.some(({ id }) => id === "routine_list"));
  const quarantined = commands.flatMap(({ id, unavailableReason }) => unavailableReason ? [{ id, reason: unavailableReason }] : []);
  assert.equal(commands.length, EXPECTED_ADMIN_COMMANDS);
  const signedIn = await surface.daemonCalls.listToolsFor({ principalId: principal.id, adminSessionChat: true });
  const unsigned = new Set(descriptors.map(({ id }) => id));
  assert.deepEqual(signedIn.map(({ id }) => id).filter(id => !unsigned.has(id)).sort(), SESSION_COMMANDS, "only a signed-in chat adds these");
  for (const id of [...ADMIN_PARITY_COMMANDS, ...ADDITIONAL_COMMANDS]) {
    assert.ok(commands.some(command => command.id === id), `missing admin parity command: ${id}`);
  }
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

function policy(descriptor: ToolDescriptor) {
  return {
    ...toolDiscoveryMetadata({ descriptor }),
    approval: descriptor.metadata?.approval,
    confirmation: descriptor.requiresConfirmation,
  };
}

test("discovered commands route to the same principal and registered policy", async t => {
  const { surface, principal, run } = await composedCommands();

  const dispatched: { id: string; principalId: string; session: boolean; target?: ToolDescriptor }[] = [];
  // Exercise the gateway without invoking any real handler or approval surface.
  t.mock.method(surface.executor, "execute", async ({ toolId, principal }: Parameters<typeof surface.executor.execute>[0]) => {
    // The registry reflects the caller's current policy only inside the dispatch scope.
    const target = surface.registry.list({}).find(tool => tool.id === toolId);
    dispatched.push({ id: toolId, principalId: principal.id, session: hasAdminSessionChat({ principal }), target });
    throw new Error("Stopped at test executor");
  });
  await surface.ready;
  const failures: string[] = [];
  for (const caller of [
    principal,
    adminSessionPrincipal({ principal, authenticated: true }),
    { id: "conformance-member" },
  ]) {
    const authenticated = hasAdminSessionChat({ principal: caller });
    const tools = await surface.daemonCalls.listToolsFor({ principalId: caller.id, adminSessionChat: authenticated });
    const commands = tools.filter(tool => tool.metadata?.callerScope !== "host-only");
    assert.ok(commands.length > 0, "The command catalog should contain commands");
    for (const command of commands) {
      const { id } = command;
      const described = await surface.executeTool({ principal: caller, run, call: { name: META_TOOLS.describe, input: { id } } });
      if (described.isError) {
        failures.push(id + " description");
        continue;
      }
      const definition = JSON.parse(String(described.content));
      const name = definition.readOnly ? META_TOOLS.executeReadonly : META_TOOLS.execute;
      dispatched.length = 0;
      await surface.executeTool({ principal: caller, run, call: { name, input: { toolId: id, input: command.inputExample ?? {} } } });
      const target = dispatched[0]?.target;
      if (!target) {
        failures.push(id + " dispatch");
        continue;
      }
      assert.deepEqual(dispatched, [{ id, principalId: caller.id, session: authenticated, target }], id);
      assert.deepEqual(policy(command), policy(target), id);
      if (definition.readOnly !== target.readOnly) failures.push(id + " readOnly");
      assert.deepEqual(toolDiscoveryMetadata({ descriptor: definition }), toolDiscoveryMetadata({ descriptor: target }), id);
    }
  }
  assert.deepEqual(failures, []);
});
