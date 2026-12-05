/** Electron run identity and the single native-resume fallback, independent of pane lifetime. */
import { DEFAULT_MAX_TERMINAL_RUNS } from "@jini-ai/daemon";
import type { AssistantHost, TurnOptions } from "@jini-ai/daemon/host";
import { selectRunHistoryPrompt } from "@jini-ai/daemon/run-start-decisions";
import { extractSessionRefFromEndEvent, shouldClearSessionOnFailedResume } from "@jini-ai/daemon/session-coordination";
import type { RunProtocolEvent } from "@jini-ai/protocol";
import { isAssistantStepBoundary } from "@jini-ai/chat/core";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { WorkspaceChatStartInput } from "./contracts/workspace-chat.ts";
import type { DesktopTurnScope } from "./desktop-agent-turn-policy.ts";
import { bindWorkspaceChatSessions, type WorkspaceChatSessionPorts } from "./workspace-chat-sessions.ts";
import { createWorkspaceAgentProjection } from "./workspace-chat-agent-events.ts";

type Pad = Record<string, never>;
export type ChatRuntime = Pick<AssistantHost<DesktopTurnScope>, "lifecycle" | "startTurn">;
export type WorkspaceChatRun = {
  runId: string;
  resume?: boolean;
  active?: boolean;
  retried?: boolean;
  ready?: Promise<void>;
  next?: Promise<WorkspaceChatRun | undefined>;
  attached?(required: { ok: boolean }, optional?: Pad): void;
};
export type WorkspaceChatStop = { requested: boolean; runId?: string };

type SessionTurn = ReturnType<ReturnType<typeof bindWorkspaceChatSessions>["begin"]>;
type Start = {
  runtime: ChatRuntime;
  input: WorkspaceChatStartInput;
  scope: DesktopTurnScope;
  stop: WorkspaceChatStop;
  checkStart(required: Pad, optional?: Pad): void;
};
type Route = {
  original: WorkspaceChatRun;
  replacement?: Promise<WorkspaceChatRun | undefined>;
  stop: WorkspaceChatStop;
  session: SessionTurn;
  initialAttach: Promise<boolean>;
};
type RunIndex = Map<string, Route | { runId: string; retried: true }>;
type EndEvent = Extract<RunProtocolEvent, { kind: "end" }>;
type RunPorts = {
  nativeSessions?: WorkspaceChatSessionPorts;
  reporter?: Pick<ErrorReporter, "record">;
};

type ObservedPorts = RunPorts & { nativeSessions: WorkspaceChatSessionPorts };

const STOP_REASON = "Stopped by the operator.";
const ACTIVITY = new Set(["tool_use", "tool_result", "text_delta", "a2ui", "mcp-ui"]);

function launchTurn(
  { input, runtime, scope }: Pick<Start, "input" | "runtime" | "scope">,
  { resumeSessionId }: { resumeSessionId?: string } = {},
): Promise<{ runId: string }> {
  // Translate only renderer DTO fields. Attachment grants require a trusted main-process binding.
  const { conversationId, model, reasoning } = input;
  if (resumeSessionId === undefined) delete scope.resumeSessionId;
  else scope.resumeSessionId = resumeSessionId;
  const options: TurnOptions<DesktopTurnScope> = {
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(model === undefined ? {} : { model }),
    ...(reasoning === undefined ? {} : { reasoning }),
    scope,
  };
  const prompt = selectRunHistoryPrompt({
    prompt: input.latestPrompt ?? input.prompt, coldStartContext: input.prompt,
    resumeSessionId, carriesOwnMemory: true,
  });
  return runtime.startTurn({ prompt, agentId: input.agentId }, options);
}

function refused(
  { event, active, attemptedResumeSessionId }: { event: EndEvent; active: boolean; attemptedResumeSessionId: string | null },
  _optional: Pad = {},
): boolean {
  // The Jini decision is broader than a refusal. A failed CLI exit (not cancellation or host
  // preflight failure) with no confirmation or activity is the signal this adapter can observe.
  return event.payload.status === "failed" && !!event.payload.code && !active
    && shouldClearSessionOnFailedResume({ event, attemptedResumeSessionId });
}

function sessionRefForSuccessfulRun(
  { event, stop }: { event: EndEvent; stop: WorkspaceChatStop },
  _optional: Pad = {},
): string | undefined {
  if (stop.requested || event.payload.status !== "succeeded") return undefined;
  return extractSessionRefFromEndEvent({ event });
}

function observeAttempt(
  { run, lifecycle, end, failed, project }: {
    run: WorkspaceChatRun; lifecycle: ChatRuntime["lifecycle"];
    end(required: { event: EndEvent; active: boolean; events: AgentEvent[] }, optional?: Pad): Promise<WorkspaceChatRun | undefined>;
    failed(required: { error: unknown }, optional?: Pad): Promise<void>;
    project: ReturnType<typeof createWorkspaceAgentProjection>;
  },
  _optional: Pad = {},
): Promise<void> {
  const events: AgentEvent[] = [];
  let unsubscribe: (() => void) | undefined;
  const onEvent = (event: RunProtocolEvent): void => {
    if (event.kind === "agent") {
      run.active ||= ACTIVITY.has(event.payload.type);
      const projected = project.agentEvent({ payload: event.payload });
      const part = projected && replyPart({ projected });
      if (part) events.push(part);
    }
    if (event.kind !== "end" || run.next) return;
    unsubscribe?.();
    run.next = end({ event, active: run.active === true, events }).catch(async (error: unknown) => {
      await failed({ error });
      return undefined;
    });
  };
  // Replay may already contain end; we still release the late handle.
  return lifecycle.stream({ runId: run.runId, onEvent }, { afterCursor: null }).then(result => {
    if (result.kind !== "ok") throw new Error("The desktop run's session stream could not be attached.");
    if (run.next) result.unsubscribe();
    else unsubscribe = result.unsubscribe;
  });
}

function replyPart({ projected }: { projected: AgentEvent }, _optional: Pad = {}): AgentEvent | null {
  // A fingerprint needs the reply text and paragraph boundaries, not the tool inputs and cards.
  if (projected.kind === "text") return projected;
  if (!isAssistantStepBoundary({ event: projected })) return null;
  if (projected.kind === "ext") return { ...projected, data: null };
  if (projected.kind === "tool_use") return { ...projected, input: null };
  return projected;
}

function releaseRoute({ routes, route }: { routes: RunIndex; route: Route }, _optional: Pad = {}): void {
  const runId = route.original.runId;
  if (!route.replacement) { routes.delete(runId); return; }
  // Keep only the ID alias after a retry completes, never its prompt or execution state.
  void route.replacement.then(run => {
    routes.delete(runId);
    if (!run) return;
    if (routes.size >= DEFAULT_MAX_TERMINAL_RUNS) dropOldestAlias({ routes });
    routes.set(runId, { runId: run.runId, retried: true });
  });
}

function dropOldestAlias({ routes }: { routes: RunIndex }, _optional: Pad = {}): void {
  // The matching Jini lifecycle record has bounded retention too. Never evict an active control.
  for (const [id, value] of routes) {
    if ("original" in value) continue;
    routes.delete(id);
    return;
  }
}

function bindRouteObserver(
  { routes, route, start, resumeSessionId, reporter, nativeSessions }: ObservedPorts & {
    routes: RunIndex; route: Route; start: Start; resumeSessionId?: string;
  },
  _optional: Pad = {},
): (required: { run: WorkspaceChatRun; resumed: boolean }, optional?: Pad) => void {
  const { session, stop } = route;
  const { runtime } = start;
  const finish = async ({ sessionRef, events }: { sessionRef?: string; events: AgentEvent[] }, _options: Pad = {}): Promise<void> => {
    await session.finish({ sessionRef, events });
    releaseRoute({ routes, route });
  };
  const report = ({ error }: { error: unknown }, _options: Pad = {}): void => {
    reporter?.record({ error, operation: "desktop.chat.session", step: "Observe desktop chat session" });
  };
  const failed = async ({ error }: { error: unknown }, _options: Pad = {}): Promise<void> => {
    report({ error });
    await finish({ events: [] });
  };

  const observe = ({ run, resumed }: { run: WorkspaceChatRun; resumed: boolean }, _options: Pad = {}): void => {
    run.ready = observeAttempt({ run, lifecycle: runtime.lifecycle, failed,
      project: createWorkspaceAgentProjection({ isDesktopTool: nativeSessions.isDesktopTool }),
      end: async ({ event, active, events }) => {
        const attemptedResumeSessionId = resumed ? resumeSessionId ?? null : null;
        if (refused({ event, active, attemptedResumeSessionId })) {
          await session.clear({});
          if (await route.initialAttach && !stop.requested && session.isPresent({})) {
            route.replacement = launchReplacement({ start, observe, failed, report, session, nativeSessions });
            const replacement = await route.replacement;
            if (replacement) return replacement;
          }
        }
        const sessionRef = sessionRefForSuccessfulRun({ event, stop });
        await finish({ sessionRef, events });
        return undefined;
      },
    });
  };
  return observe;
}

async function launchReplacement(
  { start, observe, failed, report, session, nativeSessions }: {
    start: Start;
    observe(required: { run: WorkspaceChatRun; resumed: boolean }, optional?: Pad): void;
    failed(required: { error: unknown }, optional?: Pad): Promise<void>;
    report(required: { error: unknown }, optional?: Pad): void;
    session: SessionTurn;
    nativeSessions: WorkspaceChatSessionPorts;
  },
  _optional: Pad = {},
): Promise<WorkspaceChatRun | undefined> {
  try {
    // A replacement process must use the current owner grants, including their effect on cwd.
    const { scope, cwd } = await nativeSessions.prepareScope({ scope: { addressee: start.scope.addressee }, agentId: start.input.agentId });
    if (start.stop.requested || !session.isPresent({})) return undefined;
    session.locate({ scope, cwd });
    const { runId } = await launchTurn({ ...start, scope });
    const run: WorkspaceChatRun = { runId, retried: true };
    observe({ run, resumed: false });
    void run.ready?.catch(error => failed({ error }));
    return run;
  } catch (error) {
    report({ error });
    return undefined;
  }
}

async function startObserved(
  { start, routes, session, ports }: { start: Start; routes: RunIndex; session: SessionTurn; ports: ObservedPorts },
  _optional: Pad = {},
): Promise<WorkspaceChatRun> {
  try {
    const { scope, cwd } = await ports.nativeSessions.prepareScope({ scope: start.scope, agentId: start.input.agentId });
    const resumeSessionId = await session.match({ scope, cwd });
    start.checkStart({});
    const { runId } = await launchTurn({ ...start, scope }, { resumeSessionId });
    const original: WorkspaceChatRun = { runId, resume: resumeSessionId !== undefined };
    const initialAttach = new Promise<boolean>(resolve => { original.attached = ({ ok }) => resolve(ok); });
    const route: Route = { original, stop: start.stop, session, initialAttach };
    routes.set(runId, route);
    const observe = bindRouteObserver({ ...ports, routes, route, resumeSessionId, start: { ...start, scope } });
    observe({ run: original, resumed: original.resume === true });
    original.ready = original.ready?.catch(async (error: unknown) => {
      await session.finish({ events: [] });
      releaseRoute({ routes, route });
      throw error;
    });
    return original;
  } catch (error) {
    await session.finish({ events: [] });
    throw error;
  }
}

export function createWorkspaceChatRuns(ports: RunPorts, _optional: Pad = {}): {
  start(required: Start, optional?: Pad): Promise<WorkspaceChatRun>;
  target(required: { runId: string }, optional?: Pad): Promise<WorkspaceChatRun>;
  stop(required: { runId: string; runtime: ChatRuntime }, optional?: Pad): Promise<void>;
  remove(required: { conversationId: string }, optional?: Pad): Promise<void>;
} {
  const routes: RunIndex = new Map();
  const { nativeSessions } = ports;
  const sessions = nativeSessions && bindWorkspaceChatSessions(nativeSessions);
  return {
    start: async (start, _optional = {}) => {
      const { conversationId } = start.input;
      if (!sessions || !nativeSessions || typeof conversationId !== "string" || !conversationId) {
        start.checkStart({});
        return launchTurn(start);
      }
      return startObserved({ start, routes, ports: { ...ports, nativeSessions },
        session: sessions.begin({ input: { ...start.input, conversationId } }),
      });
    },
    target: async ({ runId }, _optional = {}) => {
      const route = routes.get(runId);
      if (!route) return { runId };
      if (!("original" in route)) return route;
      return (await route.original.next) ?? route.original;
    },
    stop: async ({ runId, runtime }, _optional = {}) => {
      const route = routes.get(runId);
      if (route && "original" in route) route.stop.requested = true;
      const live = route && "original" in route ? await route.replacement : route;
      await runtime.lifecycle.cancel({ runId: live?.runId ?? runId, reason: STOP_REASON });
    },
    remove: async ({ conversationId }, _optional = {}) => { await sessions?.remove({ conversationId }); },
  };
}
