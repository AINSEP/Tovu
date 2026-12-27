import { formatIncidentCopy, UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { useCallback, useEffect, useRef, useState } from "react";

import type { VoiceInputPort } from "../voice-input-port";
import { NO_DESKTOP_SHELL_REASON, describeAvailability } from "@jini-ai/voice/react";
import { createMicPushToTalkCapture, VoiceCaptureError } from "@jini-ai/voice/browser";
import {
  INITIAL_PUSH_TO_TALK_STATE,
  describePushToTalkIndicator,
  nextPushToTalkState,
  type PushToTalkCapture,
  type TranscriptionAvailability,
  type PushToTalkEvent,
  type PushToTalkIndicator,
  type PushToTalkState,
} from "@jini-ai/voice";

/**
 * @file Orchestrates the push-to-talk gesture: probes the supplied voice port,
 * and drives {@link nextPushToTalkState} from whichever input started the hold — the mic button's
 * pointer events, or the hold-space gesture in `use-space-hold-to-talk.hooks.ts`. All decision
 * logic (which transitions are legal, what the indicator says) lives in
 * `push-to-talk-state.hooks.ts` and is tested there directly; this hook's own job is wiring that
 * pure machine to real input events and the injectable {@link PushToTalkCapture} side effect —
 * tested here against a FAKE capture (see `__tests__/use-push-to-talk.hooks.unit.test.ts`), not a
 * real microphone.
 */

function microphoneFailure({ error }: { error: unknown }): string {
  if (error instanceof VoiceCaptureError && error.code === "capture-unavailable") return error.message;
  // Jini 0.7.11 keeps this mapper private. Match names so cross-realm DOM exceptions still work.
  const name = error !== null && typeof error === "object" && "name" in error ? error.name : undefined;
  if (name === "NotAllowedError") {
    return "Microphone access was denied. Allow microphone access and try again.";
  }
  if (name === "NotFoundError") {
    return "No microphone was found. Connect a microphone and try again.";
  }
  return "Could not open the microphone. Check your microphone settings and try again.";
}

function transcriptionFailure({ error }: { error: unknown }): string {
  // The public VoiceCaptureError supplies Jini's fixed capture copy. Other errors can contain
  // browser/provider details, and Jini's voiceCaptureFailureCopy is not a public export.
  if (error instanceof VoiceCaptureError) return error.message;
  // Electron wraps the IPC error in text. Keep only the incident reference, never the wrapped copy.
  const reference = error instanceof Error
    ? error.message.match(/(?<![\w-])ERR-[A-F0-9]{4}(?:-[A-F0-9]{4}){3}(?![\w-])/i)?.[0]?.toUpperCase()
    : undefined;
  return formatIncidentCopy({
    message: "The recording could not be transcribed. Try recording again.",
    reference: reference === UNAVAILABLE_ERROR_ID ? undefined : reference,
  });
}

interface UsePushToTalkOptions {
  /** Called with the transcribed text once a recording finishes with non-empty content. Wire this
   *  to the composer's own text setter. */
  onTranscript: (text: string) => void;
  voicePort: VoiceInputPort | null;
}

export interface UsePushToTalkOverrides {
  /** Defaults to {@link createMicPushToTalkCapture}. A test passes a fake that never touches
   *  `getUserMedia`/`AudioContext`. */
  createCapture?: typeof createMicPushToTalkCapture;
}

interface PushToTalkController {
  /** `null` while the one-time availability probe is in flight — the affordance renders nothing at
   *  all in that window rather than flashing an "unavailable" state that corrects itself a tick
   *  later. `false` once confirmed unavailable (no desktop shell, or on-device recognition not
   *  installed), with {@link PushToTalkController.unavailableReason} saying why. */
  available: boolean | null;
  /** Operator-facing copy for the `available === false` case; `undefined` in every other state.
   *  Already mapped out of the port's machine-readable code by `describeVoiceUnavailability`. */
  unavailableReason: string | undefined;
  indicator: PushToTalkIndicator;
  /** Opens the microphone. Driven by the mic button's `onPointerDown` AND by the hold-space
   *  gesture. Returns true if this gesture started a new capture. */
  startHold: () => boolean;
  /** Stops recording and transcribes. The button wires this to BOTH `onPointerUp` and
   *  `onPointerLeave` — dragging off the button before releasing must still stop the recording;
   *  the microphone must never stay live with nothing pointing at it. */
  endHold: () => void;
}

// Jini Voice 0.7.11 bounds capture duration but does not time out a hung transcription.
const TRANSCRIPTION_TIMEOUT_MS = 30_000;

/** Release the recorder and discard any pending result. */
function discardCapture(capture: PushToTalkCapture): void {
  void capture.cancel().catch((error: unknown) => {
    console.error("[voice] Could not cancel voice capture", describeErrorForLog({ err: error }));
  });
}

export function usePushToTalk({ options, overrides }: { options: UsePushToTalkOptions; overrides: UsePushToTalkOverrides | undefined }, _optional = {}): PushToTalkController {
  const { onTranscript, voicePort } = options;
  const createCapture = overrides?.createCapture ?? createMicPushToTalkCapture;
  const liveState = useRef<PushToTalkState>(INITIAL_PUSH_TO_TALK_STATE);
  const [state, setState] = useState<PushToTalkState>(INITIAL_PUSH_TO_TALK_STATE);
  const [availability, setAvailability] = useState<TranscriptionAvailability | null>(null);
  const captureRef = useRef<PushToTalkCapture | null>(null);
  const transcriptionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useVoiceAvailability({ voicePort, setAvailability });

  // Event ordering must not rely on React committing a render between press and release.
  const transition = useCallback((event: PushToTalkEvent) => {
    liveState.current = nextPushToTalkState(liveState.current, event);
    setState(liveState.current);
  }, []);

  useEffect(() => () => {
    clearTimeout(transcriptionTimer.current);
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) discardCapture(capture);
  }, []);

  const { available, unavailableReason } = describeAvailability({ availability }, { appName: "Tovu" });
  const endHold = useCallback(() => {
    const capture = captureRef.current;
    if (!capture) return;
    if (liveState.current.status === "requesting-mic") {
      // The obsolete grant can still settle, but no longer owns the current hold.
      captureRef.current = null;
      liveState.current = INITIAL_PUSH_TO_TALK_STATE;
      setState(liveState.current);
      discardCapture(capture);
      return;
    }
    if (liveState.current.status !== "recording") return;

    transition({ type: "stop" });
    const finish = (event: PushToTalkEvent) => {
      if (captureRef.current !== capture) return false;
      captureRef.current = null;
      clearTimeout(transcriptionTimer.current);
      transcriptionTimer.current = undefined;
      transition(event);
      return true;
    };
    transcriptionTimer.current = setTimeout(() => {
      if (finish({ type: "transcribe-failed", reason: "Transcription timed out. Try again." })) discardCapture(capture);
    }, TRANSCRIPTION_TIMEOUT_MS);
    void capture.stopAndTranscribe().then(
      ({ text }) => {
        if (finish({ type: "transcript-ready" }) && text.trim().length > 0) onTranscript(text);
      },
      (error: unknown) => {
        console.error("[voice] Could not transcribe voice recording", describeErrorForLog({ err: error }));
        finish({ type: "transcribe-failed", reason: transcriptionFailure({ error }) });
      },
    );
  }, [onTranscript, transition]);

  const startHold = useCallback(() => {
    if (!voicePort || available !== true || captureRef.current) return false;
    const capture = createCapture(voicePort);
    captureRef.current = capture;
    transition({ type: "start" });
    void capture.start({
      onDurationLimit: () => {
        if (captureRef.current === capture) endHold();
      },
    }).then(
      () => {
        if (captureRef.current !== capture) return;
        transition({ type: "mic-granted" });
      },
      (error: unknown) => {
        console.error("[voice] Could not open the microphone", describeErrorForLog({ err: error }));
        if (captureRef.current !== capture) return;
        captureRef.current = null;
        transition({ type: "mic-denied", reason: microphoneFailure({ error }) });
      },
    );
    return true;
  }, [available, voicePort, createCapture, endHold, transition]);

  return { available, unavailableReason, indicator: describePushToTalkIndicator(state), startHold, endHold };
}

function useVoiceAvailability(
  { voicePort, setAvailability }: { voicePort: VoiceInputPort | null; setAvailability: (value: TranscriptionAvailability) => void }, _optional = {},
) {
  useEffect(() => {
    if (!voicePort) {
      setAvailability({ available: false, reason: NO_DESKTOP_SHELL_REASON });
      return undefined;
    }
    let cancelled = false;
    voicePort
      .isAvailable()
      .then((result) => {
        if (!cancelled) setAvailability(result);
      })
      .catch((error: unknown) => {
        console.error("[voice] Could not check voice input availability", describeErrorForLog({ err: error }));
        // describeAvailability maps these reason codes and never displays an unknown message.
        if (!cancelled) setAvailability({ available: false, reason: "availability-check-failed" });
      });
    return () => {
      cancelled = true;
    };
  }, [voicePort]);
}
