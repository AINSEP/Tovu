import { useEffect, useRef } from "react";
import { ConfirmDialog } from "@jini-ai/admin/react";
import { ToolInputError } from "@jini-ai/core";
import type { AssistantSubagentsPort, AssistantSubagentsSettings } from "@jini-ai/admin/shell/lib/assistant-subagents";
import { assistantSubagentsPort } from "../../lib/shell-collaborators";
import { mountPersonalMcpChat } from "./personal-mcp-chat";
import { useAdminSubagents } from "./hooks/use-admin-subagents.hooks";

type OwnerGrant = ReturnType<typeof useAdminSubagents>;

function effectiveMcp({ settings, agentId }: { settings: AssistantSubagentsSettings; agentId: string }, _optional = {}) {
  return settings.byAgent?.[agentId]?.capabilities?.userMcp ?? settings.capabilities?.userMcp ?? false;
}

function loadedSettings({ settings, loadError }: OwnerGrant, _optional = {}): AssistantSubagentsSettings {
  if (!settings || loadError) throw new ToolInputError({ message: loadError ?? "Wait for the owner settings to load, then try again." });
  return settings;
}

function loadedAgent({ grant, agentId }: { grant: OwnerGrant; agentId: string }, _optional = {}): AssistantSubagentsSettings {
  const settings = loadedSettings(grant);
  if (!settings.canEdit || settings.unavailableReason) {
    throw new ToolInputError({ message: settings.unavailableReason ?? "Only the owner can change personal MCP access." });
  }
  if (!settings.agents?.some((agent) => agent.id === agentId)) {
    throw new ToolInputError({ message: "Select an installed agent from assistant_detect_execution_agents." });
  }
  return settings;
}

function listenForPersonalMcpChanges({ port, readGrant }: { port: AssistantSubagentsPort; readGrant: () => OwnerGrant }, _optional = {}) {
  let saving = false;
  return mountPersonalMcpChat({ change: async ({ agentId, enabled }) => {
    const grant = readGrant();
    const current = effectiveMcp({ settings: loadedAgent({ grant, agentId }), agentId });
    if (saving || grant.busy) throw new ToolInputError({ message: "The owner already has a pending change to review." });
    if (current === enabled) return { status: "unchanged", agentId, enabled };

    saving = true;
    const save = grant.setAgentMcp({ agentId, enabled }).finally(() => { saving = false; });
    // The relay can answer while the owner decides. Only the existing dialog can allow the write.
    if (enabled) {
      void save;
      return { status: "confirmation-required", agentId, enabled: current };
    }

    await save;
    if (effectiveMcp({ settings: await port.read({}), agentId })) {
      throw new ToolInputError({ message: "Personal MCP access stayed on. Check the AI Assistant settings for this agent." });
    }
    return { status: "saved", agentId, enabled };
  } });
}

/** Use the same controller and owner-only dialog where the assistant requests the change. */
export function PersonalMcpChatControl({ t, port = assistantSubagentsPort, useAdminSubagentsHook = useAdminSubagents }: {
  t: (key: string) => string; port?: AssistantSubagentsPort; useAdminSubagentsHook?: typeof useAdminSubagents;
}, _optional = {}) {
  const grant = useAdminSubagentsHook({ t, port });
  const current = useRef(grant);
  useEffect(() => { current.current = grant; }, [grant]);
  useEffect(() => listenForPersonalMcpChanges({ port, readGrant: () => current.current }), [port]);
  return <>
    <ConfirmDialog {...grant.dialog} agentMayConfirm={false} />
    {grant.saveError && <p role="alert">{grant.saveError}</p>}
  </>;
}
