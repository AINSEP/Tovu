import { useMemo } from "react";
import { useT } from "@jini-ai/chat/react";
import type { VoiceInputSource } from "@jini-ai/voice";
import { createPcmVoiceSource } from "@jini-ai/voice/browser";
import {
  describeVoiceUnavailability,
  NO_DESKTOP_SHELL_REASON,
  NO_VOICE_SOURCE_REASON,
  PushToTalkMicButton as JiniPushToTalkMicButton,
  useMicButtonView,
  type MicButtonViewInput,
} from "@jini-ai/voice/react";
import type { VoiceInputPort } from "./voice-input-port";
import "@jini-ai/voice/react/styles.css";

/**
 * @file The composer's push-to-talk mic button, a `leadingAccessory` slot consumer for
 * `@jini-ai/chat/react`'s `ChatPane`. Jini Voice owns the gesture (press and hold the button, or
 * hold Space in the composer, with or without a draft), the capture, its timeout and the failure copy. Tovu supplies
 * the desktop shell's speech bridge as the source, and two lines of its own copy.
 */
const APP_NAME = "Tovu";

interface PushToTalkMicButtonProps {
  /** Receives the transcript once a recording finishes with non-empty content. Wire this to
   *  `ChatPane`'s `composerHandle.insertText` via Jini Voice's `useComposerVoiceInput`. */
  onTranscript: (text: string) => void;
  voicePort: VoiceInputPort | null;
  /** Injectable seam for a test's fake microphone. A real caller omits it. */
  createSource?: (bridge: VoiceInputPort) => VoiceInputSource;
  useTHook?: typeof useT;
}

/** Tovu's only source is the desktop shell, so "no source" here always means a plain browser tab. */
function describeMissingShell({ reason }: { reason?: string | undefined }, _optional = {}) {
  return reason === NO_VOICE_SOURCE_REASON
    ? describeVoiceUnavailability({ reason: NO_DESKTOP_SHELL_REASON }, { appName: APP_NAME })
    : undefined;
}

/** Releasing puts the transcript in the draft and never sends it, so the recording label says so. */
function useInsertingMicButtonView(input: MicButtonViewInput) {
  const view = useMicButtonView(input);
  return view?.isRecording ? { ...view, label: "Recording — release to insert" } : view;
}

export function PushToTalkMicButton({ onTranscript, voicePort, createSource = createPcmVoiceSource, useTHook = useT }: PushToTalkMicButtonProps, _optional = {}) {
  // A new source ends the active hold, so rerenders must keep the same one.
  const source = useMemo(() => (voicePort ? createSource(voicePort) : null), [voicePort, createSource]);
  return (
    <JiniPushToTalkMicButton
      source={source}
      onTranscript={onTranscript}
      appName={APP_NAME}
      describeUnavailable={describeMissingShell}
      useTHook={useTHook}
      useMicButtonViewHook={useInsertingMicButtonView}
    />
  );
}
