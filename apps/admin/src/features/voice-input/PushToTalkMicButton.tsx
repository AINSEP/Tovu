import { useRef, type PointerEvent } from "react";
import { useT } from "@jini-ai/chat/react";

import { useMicButtonView } from "@jini-ai/voice/react";
import { usePushToTalk, type UsePushToTalkOverrides } from "./hooks/use-push-to-talk.hooks";
import type { VoiceInputPort } from "./voice-input-port";
import { useSpaceHoldToTalk } from "./hooks/use-space-hold-to-talk.hooks";
import "@jini-ai/voice/react/styles.css";

/**
 * @file The composer's push-to-talk mic button — a `leadingAccessory` slot consumer for
 * `@jini-ai/chat/react`'s `ChatPane` (see `ComposerSlots`'s own docstring: "it renders the slots a
 * host supplies; it does not itself know what a 'library picker' or 'session mode' is"). This
 * component is that host-supplied content, and no change to `@jini-ai/chat` was needed for any of
 * it — the slot and the draft-insertion handle both already existed.
 *
 * Two ways to talk, one controller behind both:
 * - Press and hold this button (`startHold`/`endHold`).
 * - Hold the spacebar in an empty composer (`useSpaceHoldToTalk`). A tap remains ordinary typing.
 *
 * Rendering states are resolved in `mic-button-view.hooks.ts`, including why an unavailable runtime
 * now renders a disabled button with a reason rather than nothing at all.
 *
 */
interface PushToTalkMicButtonProps {
  /** Receives the transcript once a recording finishes with non-empty content. Wire this to
   *  `ChatPane`'s `composerHandle.insertText` via Jini Voice's `useComposerVoiceInput`. */
  onTranscript: (text: string) => void;
  voicePort: VoiceInputPort | null;
  /** Injectable seam for testing (a fake voice port and/or capture backend), same "useX" DI
   *  convention `AssistantDockProps` already uses throughout this app. A real caller omits it. */
  overrides?: UsePushToTalkOverrides;
  useTHook?: typeof useT;
  usePushToTalkHook?: typeof usePushToTalk;
  useMicButtonViewHook?: typeof useMicButtonView;
  useSpaceHoldToTalkHook?: typeof useSpaceHoldToTalk;
}

export function PushToTalkMicButton({ onTranscript, voicePort, overrides, useTHook = useT, usePushToTalkHook = usePushToTalk, useMicButtonViewHook = useMicButtonView, useSpaceHoldToTalkHook = useSpaceHoldToTalk }: PushToTalkMicButtonProps, _optional = {}) {
  const t = useTHook();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // Touch and pen events can arrive while a different pointer owns the hold.
  const holdSource = useRef<"space" | number | null>(null);
  const { available, unavailableReason, indicator, startHold, endHold } = usePushToTalkHook({ options: { onTranscript, voicePort }, overrides });
  const view = useMicButtonViewHook({ available, indicator, unavailableReason });
  const startFrom = (source: "space" | number) => {
    if (startHold()) holdSource.current = source;
  };
  const endFrom = (source: "space" | number) => {
    if (holdSource.current !== source) return;
    holdSource.current = null;
    endHold();
  };
  const startPointerHold = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button === 0) startFrom(event.pointerId);
  };
  const endPointerHold = (event: PointerEvent<HTMLButtonElement>) => endFrom(event.pointerId);
  useSpaceHoldToTalkHook({
    anchorRef: buttonRef,
    enabled: available === true,
    onEngage: () => startFrom("space"),
    onRelease: () => endFrom("space"),
  });

  if (!view) return null;
  const label = t(view.isRecording ? "Recording — release to insert" : view.label);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={view.className}
      disabled={view.disabled}
      aria-pressed={view.isRecording}
      aria-label={label}
      title={label}
      onPointerDown={startPointerHold}
      onPointerUp={endPointerHold}
      onPointerLeave={endPointerHold}
      onPointerCancel={endPointerHold}
    >
      <MicButtonContent view={view} label={label} />
    </button>
  );
}

function MicButtonContent({ view, label }: { view: NonNullable<ReturnType<typeof useMicButtonView>>; label: string }, _optional = {}) {
  return (<>
      <span className="jini-push-to-talk__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="9" y="2" width="6" height="12" rx="3" />
          <path d="M5 10a7 7 0 0 0 14 0" />
          <line x1="12" y1="19" x2="12" y2="22" />
        </svg>
      </span>
      {view.isRecording ? <span className="jini-push-to-talk__dot" aria-hidden="true" /> : null}
      <span className="jini-push-to-talk__sr-status" role="status" aria-live={view.ariaLive}>
        {label}
      </span>
  </>);
}
