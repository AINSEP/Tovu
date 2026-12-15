import { createMailboxInbox, mailboxTools } from "@jini-ai/mcp";
import { readEffectiveFailClosed } from "@jini-ai/core/settings";
import { isNonArrayRecord, ToolInputError, type ToolRegistration } from "@jini-ai/core";
import { resolveAlwaysOn, type PeerTurnStore } from "@jini-ai/daemon";
import { ADMIN_INTERFACE_NAMESPACE } from "@jini-ai/cms/settings/site/admin-interface";
import { isHostedAssistantRuntime } from "@tovu/contracts/assistant-native-fallbacks";
import { resolveHostSignals } from "#src/server/runtime/composition/host-signals";
import type { AgentDaemonCoreDeps } from "../../runtime/composition/agent-daemon-core-deps.js";
import { CHAT_ALWAYS_ON_KEY, ALWAYS_ON_KEY } from "#src/assistant/runtime-preferences";

export function liveChatPolicy({ env }: { env: NodeJS.ProcessEnv }, _options = {}) {
  const hosted = isHostedAssistantRuntime({ env }, { hostSignals: resolveHostSignals({ env }) });
  // Only the site's owner can bind a local chat. Hosted sites can serve several people.
  return { allow: !hosted && env.TOVU_WARM_CLAUDE !== "0" && env.TOVU_LIVE_CHATS !== "0", multiPrincipal: hosted };
}

export async function readAlwaysOn({ deps, env, principalId, chatId }: {
  deps: Pick<AgentDaemonCoreDeps, "workspaceId" | "ownerPrincipalId" | "siteTitleReady" | "settingsRepo" | "getEffective">;
  env: NodeJS.ProcessEnv; principalId: string; chatId: string;
}, { readFailure = "throw" }: { readFailure?: "throw" | "deny" } = {}) {
  const hostAllow = liveChatPolicy({ env }).allow && principalId === await deps.ownerPrincipalId;
  if (!hostAllow) return resolveAlwaysOn({ hostAllow });
  const scopeContext = { workspaceId: deps.workspaceId, principalId };
  return readEffectiveFailClosed({
    settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, settingsReady: deps.siteTitleReady,
    namespace: ADMIN_INTERFACE_NAMESPACE, key: CHAT_ALWAYS_ON_KEY, scopeContext,
    project: async ({ setting }) => {
      const values = { value: setting?.value };
      const chat = isNonArrayRecord(values) ? values.value[chatId] : undefined;
      const preference = typeof chat === "boolean" ? undefined : await deps.getEffective({
        deps: { repo: deps.settingsRepo }, namespace: ADMIN_INTERFACE_NAMESPACE,
        key: ALWAYS_ON_KEY, scopeContext });
      const person = preference?.sourceLayer === "user" ? preference.value : undefined;
      return resolveAlwaysOn({ hostAllow, chat: typeof chat === "boolean" ? chat : undefined,
        person: typeof person === "boolean" ? person : undefined });
    },
    denied: () => resolveAlwaysOn({ hostAllow: false }),
    deniedWarning: "Always on could not be read. This chat will disconnect after this turn. Check chat settings and try again.",
    warn: message => console.warn("[agent-daemon]", message),
  }, { readFailure });
}

// A sleeping agent releases its process hold. Keep the desktop daemon from parking while
// Jini still has addresses to serve, including aliases. Only Jini decides when to release them.
export function createScopeInbox(_input: Record<string, never>, { directory }: { directory?: string } = {}) {
  const inbox = directory === undefined ? createMailboxInbox() : createMailboxInbox({ directory });
  const active = new Set<string>();
  return {
    ...inbox,
    hold(input: Parameters<typeof inbox.hold>[0]) {
      inbox.hold(input);
      active.add(input.address);
    },
    release(input: Parameters<typeof inbox.release>[0]) {
      try { inbox.release(input); } finally { active.delete(input.address); }
    },
    active: () => active.size > 0,
    close() { active.clear(); inbox.close(); },
  };
}

// Jini receives mail itself. Its inbox can also send from a held address, but has no
// tool registration or caller-supplied retry id. Never take the sender from tool input.
export function liveChatSendTool({ inbox, senderFor }: {
  inbox: Pick<ReturnType<typeof createMailboxInbox>, "send">;
  senderFor(input: { runId: string; principalId: string }): string | undefined;
}, _options = {}): ToolRegistration {
  const { name, inputSchema } = mailboxTools.find(tool => tool.name === "send_message")!;
  const properties = Object.fromEntries(Object.entries(inputSchema.properties).filter(([key]) => key !== "id"));
  return {
    descriptor: { id: name, description: "Send a message from this chat to a local peer. Include replyTo for replies.",
      inputSchema: { ...inputSchema, properties }, sideEffects: "mutates-durable-state",
      metadata: { approval: { class: "edit", confirmation: "direct" } } },
    policy: { authorize: ({ run, principal }) => senderFor({ runId: run.id, principalId: principal.id }) ? "allow" : "deny" },
    handler: async ({ run, principal, input, signal }) => {
      const from = senderFor({ runId: run.id, principalId: principal.id });
      if (!from || signal.aborted) throw new ToolInputError({ message: "This chat is disconnected. Enable Always on and retry." });
      const args = { value: input };
      if (!isNonArrayRecord(args) || typeof args.value.to !== "string" || typeof args.value.text !== "string"
        || (args.value.replyTo !== undefined && typeof args.value.replyTo !== "string")) {
        throw new ToolInputError({ message: "Use 'to' for the peer name, 'text' for the message and 'replyTo' for an optional message ID." });
      }
      return inbox.send({ from, to: args.value.to, text: args.value.text, replyTo: args.value.replyTo });
    },
  };
}

export function createPeerTurnStore({ persistPeer, warn }: {
  persistPeer: AgentDaemonCoreDeps["persistPeer"]; warn: (input: { message: string }) => void;
}, _options = {}): PeerTurnStore {
  return {
    async record({ chat, ownerRunId, messageId, sender, text, reply, plane }) {
      try {
        await persistPeer({ chat, runId: ownerRunId, uuid: messageId, sender, text, reply, mailbox: plane === "mailbox" });
      } catch {
        warn({ message: "The peer message could not be saved. Check the site connection and ask the sender to resend." });
      }
    },
  };
}
