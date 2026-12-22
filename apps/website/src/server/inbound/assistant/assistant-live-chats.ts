/** @file Which assistant runs keep their agent process up between messages, and when one is closed. */
import { DEFAULT_LIVE_CHAT_IDLE_MS, type LiveChatPool, type LiveChatRunInput, type LiveChatsOptions } from "@jini-ai/daemon";
import { readEffectiveFailClosed, type SettingsRepoPort } from "@jini-ai/core/settings";
import { ASSISTANT_ALWAYS_ON_KEY, ASSISTANT_LIVE_CHATS_NAMESPACE } from "@tovu/contracts/assistant-live-chat-policy";

import type { AgentDaemonCoreDeps } from "#src/server/runtime/composition/agent-daemon-core-deps";
import { warmClaudeEnabled } from "./agent-daemon-scope-runtime.js";

/** The executor keeps live chats on unless it is told otherwise, so `allow` is always stated.
 * @complexity O(1). */
export function scopeLiveChats({ env, pool, hold, revoke, persist }: {
  env: NodeJS.ProcessEnv; pool: LiveChatPool; hold: () => () => void; revoke: (input: { runId: string }) => void;
  persist: AgentDaemonCoreDeps["persistPeer"];
}): LiveChatsOptions {
  return {
    allow: warmClaudeEnabled({ env }), pool, hold, revoke, idleMs: DEFAULT_LIVE_CHAT_IDLE_MS, mailbox: false,
    peerTurns: { record: async (turn) => { await persist({ uuid: turn.messageId, sender: turn.sender, text: turn.text,
      runId: turn.ownerRunId ?? "", ...(turn.reply ? { reply: turn.reply } : {}) }); } },
  };
}

/** Every owner run names itself: Jini counts a run with no identity as a second person, which closes
 * every live chat on the site. Only a saved chat message may stay live; a routine or unsaved run gets a
 * chat id of its own, so it never closes the conversation's idle process. */
export function liveChatIdentity(run: {
  isOwner: boolean; runId: string; durableMessageId: string | undefined; conversationId: string | undefined; routine: unknown;
  workspaceId: string; principalId: string; siteName: string; alwaysOn: boolean;
}): LiveChatRunInput | undefined {
  if (!run.isOwner) return undefined;
  const savedChat = run.durableMessageId && !run.routine ? run.conversationId : undefined;
  return { workspaceId: run.workspaceId, principalId: run.principalId, chatId: savedChat || `run:${run.runId}`, label: run.siteName,
    alwaysOn: Boolean(savedChat) && run.alwaysOn };
}

export type ChatAlwaysOn = { value: boolean; source: "host_locked" | "person" | "default" };

/** Read on every run, so a change applies to the next message. A failed read means off.
 * @complexity O(1), one setting read. */
export async function readChatAlwaysOn({ env, settingsRepo, getEffective, settingsReady, workspaceId }: {
  env: NodeJS.ProcessEnv; settingsRepo: SettingsRepoPort; getEffective: typeof import("@jini-ai/core/settings").getEffective;
  settingsReady: Promise<void>; workspaceId: string;
}): Promise<ChatAlwaysOn> {
  if (!warmClaudeEnabled({ env })) return { value: false, source: "host_locked" };
  return readEffectiveFailClosed<ChatAlwaysOn>({
    settingsRepo, getEffective, settingsReady, namespace: ASSISTANT_LIVE_CHATS_NAMESPACE, key: ASSISTANT_ALWAYS_ON_KEY,
    scopeContext: { workspaceId }, deniedWarning: "[agent-daemon] Always on setting unavailable; this message starts a fresh agent.",
    warn: (message: string) => console.warn(message),
    project: ({ setting }) => ({ value: setting?.value !== false, source: setting && setting.sourceLayer !== "default" ? "person" : "default" }),
    denied: () => ({ value: false, source: "default" }),
  }, {});
}

export type ChatCloseRequest = { principalId?: string; chatId?: string; afterTurn?: boolean };

/** Read a close request. Undefined means it names nothing, so nothing is closed by accident.
 * @complexity O(n) in the number of chats named. */
export function chatCloseRequests({ principalId, body }: {
  principalId: string | undefined;
  body: { everyone?: unknown; allMine?: unknown; conversationId?: unknown; conversationIds?: unknown } | undefined;
}): ChatCloseRequest[] | undefined {
  if (body?.everyone === true) return [{ afterTurn: true }];
  if (!principalId) return undefined;
  if (body?.allMine === true) return [{ principalId, afterTurn: true }];
  const ids: unknown[] = Array.isArray(body?.conversationIds) ? body.conversationIds : [body?.conversationId];
  if (!ids.every((id): id is string => typeof id === "string" && id.length > 0)) return undefined;
  return ids.map((chatId) => ({ principalId, chatId }));
}

/** A live process restarts when its environment changes, and a shell profile can set a new value on
 * every read, so one chat reuses its first read until `ttlMs` passes with no new message starting.
 * @complexity O(n) per call for n cached chats, to drop the expired ones. */
export function createChatEnvCache({ ttlMs, now = Date.now }: { ttlMs: number; now?: () => number }) {
  const entries = new Map<string, { env: Promise<NodeJS.ProcessEnv>; until: number }>();
  return ({ key, load }: { key: string; load: () => Promise<NodeJS.ProcessEnv> }): Promise<NodeJS.ProcessEnv> => {
    const at = now();
    for (const [cached, entry] of entries) if (entry.until <= at) entries.delete(cached);
    const env = entries.get(key)?.env ?? load();
    entries.set(key, { env, until: at + ttlMs });
    // A later message may have replaced an expired entry before this read failed.
    env.catch(() => { if (entries.get(key)?.env === env) entries.delete(key); });
    return env;
  };
}

export const chatEnvCache = createChatEnvCache({ ttlMs: DEFAULT_LIVE_CHAT_IDLE_MS });
