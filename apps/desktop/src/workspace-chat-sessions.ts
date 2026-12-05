/** Session continuity for the desktop pane's transcript format. Native IDs stay in Jini's store. */
import { assistantContentFromEvents, buildTranscript } from "@jini-ai/chat/core";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import type { AgentSessionStore } from "@jini-ai/daemon/store/agent-sessions";
import type { WorkspaceChatStartInput } from "./contracts/workspace-chat.ts";
import type { DesktopTurnScope } from "./desktop-agent-turn-policy.ts";

type Pad = Record<string, never>;

export type WorkspaceChatSessionPorts = {
  sessions: AgentSessionStore;
  isDesktopTool(required: { agentToolName: string }, optional?: Pad): boolean;
  carriesOwnMemory(required: { agentId: string }, optional?: Pad): boolean;
  prepareScope(required: { scope: DesktopTurnScope; agentId: string }, optional?: Pad): Promise<{ scope: DesktopTurnScope; cwd: string }>;
  fingerprint(required: { transcript: string }, optional?: Pad): string;
};

type ReplyLink = { assistantMessageId: string; fingerprint: string };
type Conversation = { active: number; owner?: object; links: Map<string, ReplyLink> };
type SessionTurn = {
  locate(required: { cwd: string; scope: DesktopTurnScope }, optional?: Pad): void;
  isPresent(required: Pad, optional?: Pad): boolean;
  match(required: { cwd: string; scope: DesktopTurnScope }, optional?: Pad): Promise<string | undefined>;
  clear(required: Pad, optional?: Pad): Promise<void>;
  finish(required: { sessionRef?: string; events: AgentEvent[] }, optional?: Pad): Promise<void>;
};

const USER_TURN_SEPARATOR = "\n\n## user\n";

function transcriptBody({ transcript }: { transcript: string }, _optional: Pad = {}): string {
  // Jini's context warning summarizes aggregate telemetry, not edits to the conversation.
  if (!transcript.startsWith("## context warning\n")) return transcript;
  const role = /\n\n## (?:user|assistant)\n/.exec(transcript);
  return role === null ? transcript : transcript.slice(role.index + 2);
}

function priorTranscript({ transcript }: { transcript: string }, _optional: Pad = {}): string | undefined {
  const body = transcriptBody({ transcript });
  // buildTranscript escapes exact role headers inside message contents.
  const latest = body.lastIndexOf(USER_TURN_SEPARATOR);
  return latest < 0 ? undefined : body.slice(0, latest);
}

function replyTranscript(
  { prompt, assistantMessageId, events }: { prompt: string; assistantMessageId: string; events: AgentEvent[] },
  _optional: Pad = {},
): string {
  const content = assistantContentFromEvents({ events });
  const reply = buildTranscript({ history: [{ id: assistantMessageId, role: "assistant", content }] });
  return `${transcriptBody({ transcript: prompt })}\n\n${reply}`;
}

function scopedFingerprint(
  { fingerprint, scope, transcript }: Pick<WorkspaceChatSessionPorts, "fingerprint"> & { scope: DesktopTurnScope; transcript: string },
  _optional: Pad = {},
): string {
  // Restricted turns for two different sites can have the same actual CLI cwd.
  return fingerprint({ transcript: JSON.stringify([scope.addressee?.siteDir ?? null, transcript]) });
}

export function bindWorkspaceChatSessions(
  { sessions, fingerprint, carriesOwnMemory }: WorkspaceChatSessionPorts,
  _optional: Pad = {},
): {
  begin(required: { input: WorkspaceChatStartInput & { conversationId: string } }, optional?: Pad): SessionTurn;
  remove(required: { conversationId: string }, optional?: Pad): Promise<void>;
} {
  const conversations = new Map<string, Conversation>();
  const clearLinks = async ({ conversationId, state }: { conversationId: string; state: Conversation }, _optional: Pad = {}): Promise<void> => {
    const keys = [...state.links.keys()];
    state.links.clear();
    await Promise.all(keys.map(agentId => sessions.clearSessionId({ conversationId, agentId })));
  };
  return {
    begin: ({ input }, _optional = {}) => {
      const { conversationId } = input;
      const state: Conversation = conversations.get(conversationId) ?? { active: 0, links: new Map<string, ReplyLink>() };
      const candidate = readCandidate({ input, state, sessions });
      const owner = {};
      state.owner = owner;
      state.active++;
      conversations.set(conversationId, state);
      const ownsLink = (): boolean => conversations.get(conversationId)?.owner === owner;
      const isPresent = (): boolean => conversations.get(conversationId) === state;
      return bindSessionTurn({ input, sessions, fingerprint, candidate, ownsLink, isPresent,
        eligible: carriesOwnMemory({ agentId: input.agentId }),
        clear: async () => {
          if (ownsLink()) await clearLinks({ conversationId, state });
          else await clearCandidate({ conversationId, state, candidate, sessions });
        },
        links: state.links,
        release: () => {
          state.active--;
          if (state.active === 0 && state.links.size === 0 && conversations.get(conversationId) === state) conversations.delete(conversationId);
        },
      });
    },
    remove: async ({ conversationId }, _optional = {}) => {
      const state = conversations.get(conversationId);
      conversations.delete(conversationId);
      if (state) await clearLinks({ conversationId, state });
    },
  };
}

type Candidate = { agentId: string; link: ReplyLink; ref: Promise<string | null> };
type SessionInput = WorkspaceChatStartInput & { conversationId: string };

function readCandidate(
  { input, state, sessions }: { input: SessionInput; state: Conversation; sessions: AgentSessionStore },
  _optional: Pad = {},
): Candidate | undefined {
  if (state.active > 0 || !input.assistantMessageId || !input.previousAssistantMessageId || !input.latestPrompt) return undefined;
  const entry = state.links.entries().next().value;
  if (!entry) return undefined;
  const [agentId, link] = entry;
  if (link.assistantMessageId !== input.previousAssistantMessageId) return undefined;
  return { agentId, link, ref: sessions.getSessionId({ conversationId: input.conversationId, agentId }) };
}

async function clearCandidate(
  { conversationId, state, candidate, sessions }: {
    conversationId: string; state: Conversation; candidate?: Candidate; sessions: AgentSessionStore;
  },
  _optional: Pad = {},
): Promise<void> {
  // A refused resume may have overlapped a cold start. Clear only the link it actually used,
  // never a link the other turn wrote while it was running.
  if (!candidate || state.links.get(candidate.agentId) !== candidate.link) return;
  state.links.delete(candidate.agentId);
  await sessions.clearSessionId({ conversationId, agentId: candidate.agentId });
}

function matchCandidate(
  { candidate, agentId, digest }: { candidate?: Candidate; agentId: string; digest: string | undefined },
  _optional: Pad = {},
): Promise<string | null> | undefined {
  if (candidate?.agentId !== agentId || candidate.link.fingerprint !== digest) return undefined;
  return candidate.ref;
}

function bindSessionTurn(
  { input, sessions, fingerprint, eligible, candidate, ownsLink, isPresent, clear, links, release }: {
    input: SessionInput; sessions: AgentSessionStore; fingerprint: WorkspaceChatSessionPorts["fingerprint"];
    eligible: boolean; candidate?: Candidate; ownsLink: () => boolean; isPresent: () => boolean;
    clear: SessionTurn["clear"]; links: Conversation["links"]; release: () => void;
  },
  _optional: Pad = {},
): SessionTurn {
  let location: { agentId: string; scope: DesktopTurnScope } | undefined;
  let finished = false;
  const { conversationId, assistantMessageId } = input;
  const locate = ({ cwd, scope }: { cwd: string; scope: DesktopTurnScope }, _optional: Pad = {}): string => {
    // Native threads retain their launch directory, even on CLIs that ignore cwd flags on resume.
    const agentId = JSON.stringify([input.agentId, input.model ?? null, cwd]);
    location = { agentId, scope };
    return agentId;
  };
  return {
    locate,
    isPresent,
    match: async ({ cwd, scope }, _optional = {}) => {
      const agentId = locate({ cwd, scope });
      const prior = eligible ? priorTranscript({ transcript: input.prompt }) : undefined;
      const digest = prior === undefined ? undefined : scopedFingerprint({ fingerprint, scope, transcript: prior });
      const ref = await matchCandidate({ candidate, agentId, digest });
      if (!ref) await clear({});
      return isPresent() ? ref ?? undefined : undefined;
    },
    clear,
    finish: async ({ sessionRef, events }, _optional = {}) => {
      if (finished) return;
      finished = true;
      try {
        if (!ownsLink()) return;
        await clear({});
        if (!ownsLink() || !eligible || !location || !sessionRef || !assistantMessageId) return;
        const { agentId, scope } = location;
        const transcript = replyTranscript({ prompt: input.prompt, assistantMessageId, events });
        links.set(agentId, { assistantMessageId, fingerprint: scopedFingerprint({ fingerprint, scope, transcript }) });
        await sessions.setSessionId({ conversationId, agentId, sessionId: sessionRef });
      } finally { release(); }
    },
  };
}
