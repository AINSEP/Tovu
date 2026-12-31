/**
 * The one place Settings > Notifications takes effect: a sound and a desktop notification when an
 * assistant run reaches its end. It watches the handlers the chat already gets from the transport,
 * so nothing is polled and no extra stream is opened.
 */
import type { ChatTransport, RunHandlers } from "@jini-ai/chat/core";
import { playSound, showCompletionNotification } from "@jini-ai/ui";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { t } from "./assistant-run-alerts-i18n";
import { loadNotifications } from "./settings-tabs";
import { adminLogger } from "./shell-collaborators";

export type RunOutcome = "succeeded" | "failed";
type TurnState = Parameters<NonNullable<RunHandlers["onTurnState"]>>[0];

const COPY: Record<RunOutcome, { title: string; body: string }> = {
  succeeded: { title: "Assistant finished", body: "Your request is done." },
  failed: { title: "Assistant could not finish", body: "Open the chat to see what happened." },
};

/** A visible but unfocused window counts as out of view: the person is working somewhere else. */
function pageIsInView(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

interface RunTiming {
  started: number;
  conversationId?: string | null;
}

declare global {
  interface Window {
    tovuRunAlerts?: { finished(failed: boolean): Promise<boolean> };
  }
}

async function desktopAlert(status: RunOutcome, timing: RunTiming, ended: number) {
  const bridge = window.tovuRunAlerts;
  if (!bridge || ended - timing.started <= 60_000) return;
  const clicked = await bridge.finished(status === "failed");
  if (!clicked) return;
  const query = timing.conversationId ? "?conversation=" + encodeURIComponent(timing.conversationId) : "";
  navigate({ routePath: "/ai-assistant" + query });
}

type RunAlertPorts = {
  timing?: RunTiming;
  load?: typeof loadNotifications;
  play?: typeof playSound;
  notify?: typeof showCompletionNotification;
  inView?: () => boolean;
  logger?: Pick<typeof adminLogger, "warn">;
};

function resolveAlertPorts({
  load = loadNotifications, play = playSound, notify = showCompletionNotification, inView = pageIsInView, logger = adminLogger,
}: RunAlertPorts) {
  return { load, play, notify, inView, logger };
}

/**
 * Alerts exactly as the saved preferences say. The preferences are read when the run ends, so a
 * change in Settings applies without a reload. Never rejects: a missed alert must not become a
 * failed run, and blocked audio or a denied permission is the browser's answer, not an error.
 */
export async function alertRunFinished({ status }: { status: RunOutcome }, optional: RunAlertPorts = {}): Promise<void> {
  const ended = Date.now();
  const { load, play, notify, inView, logger } = resolveAlertPorts(optional);
  try {
    const preferences = await load();
    playRunSound({ status, preferences, play });
    if (!preferences.desktopEnabled) return;
    if (optional.timing && window.tovuRunAlerts) return await desktopAlert(status, optional.timing, ended);
    await notifyRunFinished({ status, notify, inView });
  } catch (error) {
    warnAlertFailure({ error, logger });
  }
}

function playRunSound({ status, preferences, play }: {
  status: RunOutcome;
  preferences: Awaited<ReturnType<typeof loadNotifications>>;
  play: typeof playSound;
}, _optional = {}): void {
  if (!preferences.soundEnabled) return;
  play({ id: status === "succeeded" ? preferences.successSoundId : preferences.failureSoundId });
}

async function notifyRunFinished({ status, notify, inView }: {
  status: RunOutcome;
  notify: typeof showCompletionNotification;
  inView: () => boolean;
}, _optional = {}) {
  if (inView()) return;
  const locale = document.documentElement.lang || "en";
  await notify({
    status,
    title: t({ locale, key: COPY[status].title }),
    body: t({ locale, key: COPY[status].body }),
    tagPrefix: "tovu-assistant",
  });
}

function warnAlertFailure({ error, logger }: { error: unknown; logger: Pick<typeof adminLogger, "warn"> }) {
  logger.warn({ message: "[run-alerts] The end-of-run alert could not be raised." },
    { meta: { reason: error instanceof Error ? error.message : String(error) } });
}

/** How a run that closed without a saved terminal status ended. `undefined` means "say nothing":
 *  stopped, waiting for an answer, or a subscription that ended because the run no longer exists
 *  (no events, no state). */
function outcomeAtClose({ state, errored, eventCount }: { state: TurnState | undefined; errored: boolean; eventCount: number }): RunOutcome | undefined {
  if (state === "canceled" || state === "interrupted") return undefined;
  if (errored || state === "failed") return "failed";
  return eventCount > 0 || state === "succeeded" ? "succeeded" : undefined;
}

function isEnd(status: string | undefined): status is RunOutcome | "canceled" {
  return status === "succeeded" || status === "failed" || status === "canceled";
}

/** Wraps one subscription's handlers. `live` starts false for a reattached run: it may have ended
 *  long ago, and only a run seen still working can end "now". */
function watchRun({ handlers, live, stopped, alerted, alert, timing, active }: {
  active: Map<string, RunTiming>;
  timing: RunTiming;
  handlers: RunHandlers;
  live: boolean;
  stopped: () => boolean;
  alerted: Set<string>;
  alert: ((required: { status: RunOutcome }) => unknown) | undefined;
}) {
  const run = { live, done: false, errored: false, state: undefined as TurnState | undefined, ids: new Set<string>() };
  const named = (runId: string | undefined) => {
    if (!runId) return;
    run.ids.add(runId);
    if (run.done) alerted.add(runId);
  };
  const settle = (status: RunOutcome | "canceled" | undefined) => {
    if (run.done || !status) return;
    run.done = true;
    const repeated = [...run.ids].some((id) => alerted.has(id));
    for (const id of run.ids) { alerted.add(id); active.delete(id); }
    if (status === "canceled" || !run.live || repeated || stopped()) return;
    if (alert) void alert({ status });
    else void alertRunFinished({ status }, { timing });
  };
  const watched: RunHandlers = {
    ...handlers,
    onConversation: (id) => {
      timing.conversationId = id;
      handlers.onConversation?.(id);
    },
    onTurnState: (state) => {
      if (state !== "disconnected") run.state = state;
      handlers.onTurnState?.(state);
    },
    // Settle before forwarding: the chat may drop this subscription while it handles the end.
    onTerminal: (event) => {
      named(event.runId);
      settle(event.status);
      handlers.onTerminal?.(event);
    },
    onError: (error) => {
      run.errored = true;
      handlers.onError(error);
    },
    onDone: (events) => {
      settle(outcomeAtClose({ state: run.state, errored: run.errored, eventCount: events.length }));
      handlers.onDone(events);
    },
  };
  // Added only when the chat has them: the transport changes what it sends based on their presence.
  if (handlers.onCheckpoint) {
    watched.onCheckpoint = (message) => {
      named(message.runId);
      if (message.startedAt !== undefined) timing.started = message.startedAt;
      if (isEnd(message.runStatus)) settle(message.runStatus);
      else run.live = true;
      handlers.onCheckpoint?.(message);
    };
  }
  if (handlers.onDuplicate) {
    watched.onDuplicate = (settlement) => {
      run.done = true;
      handlers.onDuplicate?.(settlement);
    };
  }
  return { handlers: watched, named, settle };
}

/** `transport` with one alert per run that ends while this page follows it. A run the person
 *  stopped is silent. */
export function withRunAlerts<T extends ChatTransport>({ transport }: { transport: T }, {
  alert,
}: { alert?: (required: { status: RunOutcome }) => unknown } = {}): T {
  const alerted = new Set<string>();
  const active = new Map<string, RunTiming>();
  return {
    ...transport,
    startRun: async (input, handlers) => {
      const stopped = () => input.signal.aborted || input.cancelSignal?.aborted === true;
      const timing = { started: Date.now(), conversationId: input.conversationId };
      const run = watchRun({ handlers, active, live: true, stopped, alerted, alert, timing });
      try {
        const accepted = await transport.startRun(input, run.handlers);
        run.named(accepted.runId);
        if (!alerted.has(accepted.runId)) active.set(accepted.runId, timing);
        return accepted;
      } catch (error) {
        run.settle("failed");
        throw error;
      }
    },
    reattachRun: (runId, handlers, options) => {
      const timing = active.get(runId) ?? { started: Date.now() };
      const run = watchRun({ handlers, active, timing, live: false, stopped: () => options?.signal?.aborted === true, alerted, alert });
      run.named(runId);
      return transport.reattachRun(runId, run.handlers, options);
    },
    stopRun: (runId) => {
      active.delete(runId);
      alerted.add(runId);
      return transport.stopRun(runId);
    },
  };
}
