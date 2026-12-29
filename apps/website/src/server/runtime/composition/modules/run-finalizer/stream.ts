import type { RunSettlement } from "#src/assistant/index";
import { translateRunFrame } from "#src/contracts/core/assistant-run-events";
import { readSseFrames } from "@jini-ai/chat/core/run-events";

import type { Checkpointer } from "./checkpointer.js";
import { interruptionEvents, type Watch } from "./watch-state.js";
import { releaseUnreadBody } from "@jini-ai/chat/core/durable-runs/run-finalizer";

/**
 * @file Reads one events connection of a watched run. It owns the `events`, `retainedEvents`,
 * `replayCursor`, `frameCarry` and `failed` fields of the `Watch` it is given, sets `terminal` on an end frame,
 * releases the body of a response it will not read, and hands every other frame to the
 * checkpointer.
 */

/** What one connection came to, or (`unresolved`) what the bounded wait around it concluded. */
export type StreamResult = { kind: "ended"; status: RunSettlement["status"] } | { kind: "gone" } | { kind: "dropped" } | { kind: "unresolved" };

export interface StreamReader {
  /** Rejects when the daemon request or the body fails; the caller treats that as a dropped stream. */
  read(required: { watch: Watch }, optional?: {}): Promise<StreamResult>;
}

function applyStreamFrame(
  { checkpointer, watch, frame }: { checkpointer: Checkpointer; watch: Watch; frame: { event: string; data: string } },
  _optional = {},
): StreamResult | undefined {
  const outcome = translateRunFrame({ kind: frame.event, raw: frame.data }, { carry: watch.frameCarry });
  watch.events.push(...outcome.events);
  if (outcome.error) watch.failed = true;
  if (outcome.terminal) {
    watch.terminal = true;
    return { kind: "ended", status: watch.failed && outcome.terminal === "succeeded" ? "failed" : outcome.terminal };
  }
  checkpointer.onFrame({ watch });
  return undefined;
}

/** A connection with no resume position replays from event 0, so what an earlier one collected is
 *  discarded rather than doubled. */
function startReplay({ watch }: { watch: Watch }, _optional = {}): void {
  watch.retainedEvents = [...interruptionEvents({ watch })];
  watch.events = [...watch.attemptBase];
  watch.frameCarry = {};
  watch.failed = false;
}

/** A response with no events to read. A refused resume position (400 invalid, 409 no longer held)
 *  is forgotten, so the next connection replays from the start instead of failing the same way. */
function unreadable({ watch, response }: { watch: Watch; response: Response }, _optional = {}): StreamResult {
  releaseUnreadBody({ response });
  if (response.status === 404) return { kind: "gone" };
  if (response.status === 400 || response.status === 409) watch.replayCursor = undefined;
  return { kind: "dropped" };
}

/** Reads one connection to the end. A reconnect asks only for the frames after the last one applied,
 *  keeping what is already collected. */
async function readStream({ checkpointer, watch }: { checkpointer: Checkpointer; watch: Watch }, _optional = {}): Promise<StreamResult> {
  const signal = watch.abortStream.signal;
  const afterCursor = watch.replayCursor;
  const response = await watch.daemon.openEvents({ runId: watch.runId, principalId: watch.principalId }, { signal, afterCursor });
  if (signal.aborted) {
    // The stream was already aborted; body cancellation is best-effort cleanup.
    releaseUnreadBody({ response });
    return { kind: "dropped" };
  }
  if (!response.ok || !response.body) return unreadable({ watch, response });
  if (!afterCursor) startReplay({ watch });
  // Cancel the reader as well as HTTP when a bounded resolution settles the row. Fakes may
  // ignore the request signal; late frames must not change a settled watch's checkpoint.
  for await (const frame of readSseFrames({ body: response.body.pipeThrough(new TransformStream(), { signal }) }, { includeCursor: true })) {
    if (signal.aborted) return { kind: "dropped" };
    const result = applyStreamFrame({ checkpointer, watch, frame });
    // A frame without a position clears it: the next connection then replays instead of doubling.
    watch.replayCursor = frame.cursor;
    if (result) return result;
  }
  return { kind: "dropped" };
}

/** @complexity O(1) to build; a read costs O(frame bytes) plus what the checkpointer documents. */
export function createStreamReader({ checkpointer }: { checkpointer: Checkpointer }, _optional = {}): StreamReader {
  return { read: ({ watch }, _options = {}) => readStream({ checkpointer, watch }) };
}
