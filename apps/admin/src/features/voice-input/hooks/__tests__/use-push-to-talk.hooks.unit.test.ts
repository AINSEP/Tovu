import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePushToTalk } from "../use-push-to-talk.hooks";
import type { PushToTalkCapture, TranscriptionAvailability, TranscriptionResult } from "@jini-ai/voice";
import { VoiceCaptureError } from "@jini-ai/voice/browser";
import type { VoiceInputPort } from "../../voice-input-port";

/**
 * @file Tests `usePushToTalk`'s orchestration — availability probing, pointer-down/up wiring, and
 * every capture outcome (mic granted, mic denied, transcript delivered, transcribe failed) — all
 * against a FAKE `VoiceInputPort` and a FAKE `PushToTalkCapture`. No real microphone, `AudioContext`,
 * or Electron IPC is touched anywhere in this file. Jini tests the recorder and its cleanup.
 */

function fakePort(overrides: Partial<VoiceInputPort> = {}): VoiceInputPort {
  return {
    isAvailable: vi.fn().mockResolvedValue({ available: true }),
    transcribe: vi.fn().mockResolvedValue({ text: "", elapsedMs: 0 }),
    ...overrides,
  };
}

function fakeCapture(overrides: Partial<PushToTalkCapture> = {}): PushToTalkCapture {
  return {
    start: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    stopAndTranscribe: vi.fn().mockResolvedValue({ text: "", elapsedMs: 0 }),
    ...overrides,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("usePushToTalk — availability", () => {
  it.each(["resolve", "reject"] as const)("ignores a replaced port's late probe %s", async outcome => {
    let resolve!: (value: TranscriptionAvailability) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<TranscriptionAvailability>((done, fail) => { resolve = done; reject = fail; });
    const oldPort = fakePort({ isAvailable: () => pending });
    const { result, rerender } = renderHook(({ port }) => usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: port }, overrides: undefined }), {
      initialProps: { port: oldPort },
    });
    expect(result.current.available).toBeNull();
    rerender({ port: fakePort() });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      if (outcome === "resolve") resolve({ available: false, reason: "on-device-recognition-unavailable" });
      else reject(new Error("old bridge closed"));
      await pending.catch(() => {});
    });
    expect(result.current.available).toBe(true);
    expect(result.current.unavailableReason).toBeUndefined();
  });

  it("reports unavailable immediately when there is no voice port at all (plain browser tab)", async () => {
    const { result } = renderHook(() => usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: null }, overrides: undefined }));
    await waitFor(() => expect(result.current.available).toBe(false));
    // The affordance now renders in this state, so the reason has to be real copy an operator can
    // act on — not an empty tooltip and not the raw code.
    expect(result.current.unavailableReason).toBe(
      "Voice input needs the Tovu desktop app — transcription runs on your Mac, never in the cloud.",
    );
  });

  it("starts null (probe in flight) then settles to the port's own isAvailable() result", async () => {
    const port = fakePort({ isAvailable: vi.fn().mockResolvedValue({ available: true }) });
    const { result } = renderHook(() => usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: port }, overrides: undefined }));
    expect(result.current.available).toBeNull();
    expect(result.current.unavailableReason).toBeUndefined();
    await waitFor(() => expect(result.current.available).toBe(true));
    // Nothing to explain once it works — a stale reason here would render as a disabled button.
    expect(result.current.unavailableReason).toBeUndefined();
  });

  it("settles to false when the port reports itself unavailable (e.g. on-device assets missing)", async () => {
    const port = fakePort({ isAvailable: vi.fn().mockResolvedValue({ available: false, reason: "on-device-recognition-unavailable" }) });
    const { result } = renderHook(() => usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: port }, overrides: undefined }));
    await waitFor(() => expect(result.current.available).toBe(false));
    // The port's machine-readable code, mapped to operator copy — proves the code reaches the UI
    // rather than being dropped on the floor as it was before.
    expect(result.current.unavailableReason).toBe(
      "macOS on-device dictation is not installed. Turn it on in System Settings › Keyboard › Dictation.",
    );
  });

  it("shows the failed-check copy when the availability IPC rejects", async () => {
    const port = fakePort({ isAvailable: vi.fn().mockRejectedValue(new Error("Error invoking remote method 'tovu:speech:isAvailable': IPC channel closed")) });
    const { result } = renderHook(() => usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: port }, overrides: undefined }));
    await waitFor(() => expect(result.current.available).toBe(false));
    // A failed check is not a confirmed lack of support, and transport details stay out of the tooltip.
    expect(result.current.unavailableReason).toBe("Could not check voice input availability. Reopen the voice controls to try again.");
  });

  it("logs only the redacted failure class when the availability check rejects", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    const voicePort = fakePort({ isAvailable: vi.fn().mockRejectedValue(new TypeError("private IPC detail")) });
    renderHook(() => usePushToTalk({ options: { onTranscript: vi.fn(), voicePort }, overrides: undefined }));
    await waitFor(() => expect(logError).toHaveBeenCalledExactlyOnceWith("[voice] Could not check voice input availability", "TypeError"));
  });
});

describe("usePushToTalk — recording lifecycle", () => {
  it("finishes once when the browser capture reaches its duration limit before release", async () => {
    let onLimit: (() => void) | undefined;
    const capture = fakeCapture({
      start: async (options) => { onLimit = options?.onDurationLimit; },
      stopAndTranscribe: vi.fn().mockResolvedValue({ text: "bounded recording", elapsedMs: 0 }),
    });
    const voicePort = fakePort();
    const onTranscript = vi.fn();
    const { result } = renderHook(() => usePushToTalk({ options: { onTranscript, voicePort }, overrides: { createCapture: () => capture } }));
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => { result.current.startHold(); });
    expect(result.current.indicator.isRecording).toBe(true);
    await act(async () => { onLimit?.(); });
    act(() => result.current.endHold());
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("bounded recording");
  });

  it("ignores another hold start while a recording is already active", async () => {
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue({ text: "one recording", elapsedMs: 0 }) });
    const port = fakePort();
    const onTranscript = vi.fn();
    const createCapture = vi.fn(() => capture);
    const { result } = renderHook(() => usePushToTalk({ options: { onTranscript, voicePort: port }, overrides: { createCapture } }));
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(() => { result.current.startHold(); });
    expect(createCapture).toHaveBeenCalledTimes(1);
    expect(result.current.indicator.isRecording).toBe(true);
    act(() => result.current.endHold());
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("one recording"));
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
  });

  it("starts another hold before the previous microphone grant settles", async () => {
    let grant!: () => void;
    const start = new Promise<void>(resolve => { grant = resolve; });
    const discarded = fakeCapture({
      start: () => start,
    });
    const next = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue({ text: "next hold", elapsedMs: 0 }) });
    const port = fakePort();
    const onTranscript = vi.fn();
    let attempts = 0;
    const { result } = renderHook(() => usePushToTalk({ options: { onTranscript, voicePort: port }, overrides: {
      createCapture: () => attempts++ === 0 ? discarded : next,
    } }));
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => { result.current.startHold(); });
    act(() => result.current.endHold());
    expect(discarded.cancel).toHaveBeenCalledTimes(1);
    expect(discarded.stopAndTranscribe).not.toHaveBeenCalled();
    expect(result.current.indicator.label).toBe("Hold to talk");
    expect(onTranscript).not.toHaveBeenCalled();
    act(() => { result.current.startHold(); });
    expect(next.start).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    await act(async () => { grant(); await start; });
    expect(result.current.indicator.isRecording).toBe(true);
    expect(discarded.stopAndTranscribe).not.toHaveBeenCalled();
    act(() => result.current.endHold());
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("next hold"));
    expect(onTranscript).toHaveBeenCalledTimes(1);
  });

  it("pointerdown -> mic granted -> recording indicator; pointerup -> transcript delivered to onTranscript", async () => {
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue({ text: "publish the homepage", elapsedMs: 0 }) });
    const port = fakePort();
    const onTranscript = vi.fn();
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript, voicePort: port }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));

    act(() => result.current.endHold());
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(false));

    expect(onTranscript).toHaveBeenCalledWith("publish the homepage");
    expect(capture.start).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
  });

  it("does not call onTranscript when the recognizer returns only whitespace/empty text", async () => {
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue({ text: "   ", elapsedMs: 0 }) });
    const onTranscript = vi.fn();
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript, voicePort: fakePort() }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(() => result.current.endHold());
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(false));

    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("shows plain words when the browser rejects microphone access with NotAllowedError", async () => {
    const denial = new DOMException("NotAllowedError: Permission denied", "NotAllowedError");
    const capture = fakeCapture({ start: vi.fn().mockRejectedValue(denial) });
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: fakePort() }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.label).toBe(
      "Microphone access was denied. Allow microphone access and try again.",
    ));
    expect(result.current.indicator.isRecording).toBe(false);
  });

  it("logs only the redacted failure class when microphone capture rejects", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    const voicePort = fakePort();
    const capture = fakeCapture({ start: vi.fn().mockRejectedValue(new TypeError("private microphone detail")) });
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript: vi.fn(), voicePort }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => { result.current.startHold(); });
    expect(logError).toHaveBeenCalledExactlyOnceWith("[voice] Could not open the microphone", "TypeError");
  });

  it("shows unsupported-browser copy when microphone capture is unavailable", async () => {
    const voicePort = fakePort();
    const capture = fakeCapture({ start: vi.fn().mockRejectedValue(new VoiceCaptureError("capture-unavailable")) });
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript: vi.fn(), voicePort }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => { result.current.startHold(); });
    expect(result.current.indicator.label).toBe("This browser does not support microphone recording.");
  });

  it("logs only the redacted failure class when transcription rejects", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    const voicePort = fakePort();
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockRejectedValue(new TypeError("private recognizer detail")) });
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript: vi.fn(), voicePort }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => { result.current.startHold(); });
    await act(async () => { result.current.endHold(); });
    expect(logError).toHaveBeenCalledExactlyOnceWith("[voice] Could not transcribe voice recording", "TypeError");
  });

  it.each([
    {
      kind: "provider errors",
      error: new Error("on-device-recognition-unavailable"),
      copy: "The recording could not be transcribed. Try recording again.",
    },
    {
      kind: "known capture failures",
      error: new VoiceCaptureError("empty-recording"),
      copy: "No audio was captured. Hold the microphone button while speaking.",
    },
    {
      kind: "a rejection with a real incident ID",
      error: new Error("Error invoking remote method 'tovu:speech:transcribe': private recognizer detail (error ERR-1A2B-3C4D-5E6F-7A8B)"),
      copy: "The recording could not be transcribed. Try recording again. (error ERR-1A2B-3C4D-5E6F-7A8B)",
    },
    {
      kind: "a rejection with the unavailable incident ID",
      error: new Error("private recognizer detail (error ERR-0000-0000-0000-0000)"),
      copy: "The recording could not be transcribed. Try recording again.",
    },
    {
      kind: "a rejection with a malformed incident ID",
      error: new Error("private recognizer detail (error ERR-1A2B-3C4D-5E6F-XYZW)"),
      copy: "The recording could not be transcribed. Try recording again.",
    },
  ])("shows plain transcription copy for $kind and never calls onTranscript", async ({ error, copy }) => {
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockRejectedValue(error) });
    const onTranscript = vi.fn();
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript, voicePort: fakePort() }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(() => result.current.endHold());
    await waitFor(() => expect(result.current.indicator.label).toBe(copy));

    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("ignores a hold start while unavailable — never starts a capture with no confirmed port", async () => {
    const capture = fakeCapture();
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: null }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(false));

    act(() => { result.current.startHold(); });

    expect(capture.start).not.toHaveBeenCalled();
  });

  it("ignores a pointerup with no prior pointerdown (no matching in-flight capture)", async () => {
    const capture = fakeCapture();
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: fakePort() }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => result.current.endHold());

    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(result.current.indicator.isRecording).toBe(false);
  });

  it("cancels a press and release delivered in the same React batch", async () => {
    const capture = fakeCapture();
    // Port identity drives the availability effect. Keep the fixture stable across rerenders.
    const voicePort = fakePort();
    const onTranscript = vi.fn();
    const { result } = renderHook(() => usePushToTalk({
      options: { onTranscript, voicePort },
      overrides: { createCapture: () => capture },
    }));
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      expect(result.current.startHold()).toBe(true);
      result.current.endHold();
      await Promise.resolve();
    });
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(result.current.indicator.isRecording).toBe(false);
  });

  it("cancels on release before a pending permission prompt resolves", async () => {
    let resolveStart: () => void = () => {};
    const startPromise = new Promise<void>((resolve) => {
      resolveStart = resolve;
    });
    const capture = fakeCapture({ start: vi.fn().mockReturnValue(startPromise) });
    const voicePort = fakePort();
    const onTranscript = vi.fn();
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript, voicePort }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => { result.current.startHold(); });
    expect(result.current.indicator.label).toBe("Requesting microphone…");

    act(() => result.current.endHold());
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(result.current.indicator.label).toBe("Hold to talk");
    await act(async () => { resolveStart(); await startPromise; });
    expect(result.current.indicator.label).toBe("Hold to talk");
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("times out a hung recognizer and ignores its late result during the next hold", async () => {
    let deliverLate!: (result: TranscriptionResult) => void;
    const hung = fakeCapture({ stopAndTranscribe: () => new Promise((resolve) => { deliverLate = resolve; }) });
    const next = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue({ text: "second hold", elapsedMs: 0 }) });
    const createCapture = vi.fn().mockReturnValueOnce(hung).mockReturnValueOnce(next);
    const onTranscript = vi.fn();
    const port = fakePort();
    const { result } = renderHook(() => usePushToTalk({
      options: { onTranscript, voicePort: port },
      overrides: { createCapture },
    }));
    await waitFor(() => expect(result.current.available).toBe(true));

    vi.useFakeTimers();
    try {
      await act(async () => { result.current.startHold(); });
      expect(result.current.indicator.isRecording).toBe(true);
      act(() => result.current.endHold());
      expect(result.current.indicator.label).toBe("Transcribing…");

      act(() => vi.advanceTimersByTime(30_000));
      expect(result.current.indicator.label).toBe("Transcription timed out. Try again.");
      await act(async () => { result.current.startHold(); });
      expect(result.current.indicator.isRecording).toBe(true);

      await act(async () => { deliverLate({ text: "too late", elapsedMs: 0 }); });
      expect(onTranscript).not.toHaveBeenCalled();
      expect(result.current.indicator.isRecording).toBe(true);
      await act(async () => { result.current.endHold(); });
      expect(onTranscript.mock.calls).toEqual([["second hold"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a retry after an error works: pointerdown from the error state starts a fresh capture", async () => {
    const deniedCapture = fakeCapture({ start: vi.fn().mockRejectedValue(new Error("Permission denied")) });
    const grantedCapture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue({ text: "retry worked", elapsedMs: 0 }) });
    let callCount = 0;
    const onTranscript = vi.fn();
    const { result } = renderHook(() =>
      usePushToTalk({ options: { onTranscript, voicePort: fakePort() }, overrides: { createCapture: () => (callCount++ === 0 ? deniedCapture : grantedCapture) } }
      ),
    );
    await waitFor(() => expect(result.current.available).toBe(true));

    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.label).toBe(
      "Could not open the microphone. Check your microphone settings and try again.",
    ));

    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(() => result.current.endHold());
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("retry worked"));
  });
});

/**
 * Unmounting the composer (closing the assistant, navigating away) runs no pointer handler, so the
 * hook itself has to let go of the microphone — whether the hold is already recording or still
 * waiting on the permission prompt.
 */
describe("usePushToTalk — unmount releases the microphone", () => {
  it.each(["recording", "requesting-mic"] as const)("reports cleanup failures after unmount from %s", async phase => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    let grant!: () => void;
    const start = new Promise<void>(resolve => { grant = resolve; });
    const capture = fakeCapture({
      start: () => phase === "recording" ? Promise.resolve() : start,
      cancel: vi.fn(async () => { throw new Error("cleanup failed"); }),
    });
    const port = fakePort();
    const onTranscript = vi.fn();
    const { result, unmount } = renderHook(() => usePushToTalk({ options: { onTranscript, voicePort: port }, overrides: { createCapture: () => capture } }));
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => { result.current.startHold(); });
    if (phase === "recording") await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    else expect(result.current.indicator.label).toBe("Requesting microphone…");
    await act(async () => { unmount(); });
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    if (phase === "requesting-mic") await act(async () => { grant(); await start; });
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    await waitFor(() => expect(logError).toHaveBeenCalledWith("[voice] Could not cancel voice capture", "Error"));
    logError.mockRestore();
  });

  it("unmount while recording stops the capture", async () => {
    const capture = fakeCapture();
    const onTranscript = vi.fn();
    const { result, unmount } = renderHook(() =>
      usePushToTalk({ options: { onTranscript, voicePort: fakePort() }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => { result.current.startHold(); });
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));

    unmount();

    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("unmount while the permission prompt is still open releases the capture once it resolves", async () => {
    let grantMic!: () => void;
    const capture = fakeCapture({
      start: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            grantMic = resolve;
          }),
      ),
    });
    const { result, unmount } = renderHook(() =>
      usePushToTalk({ options: { onTranscript: vi.fn(), voicePort: fakePort() }, overrides: { createCapture: () => capture } }),
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => { result.current.startHold(); });
    expect(capture.start).toHaveBeenCalledTimes(1);

    unmount();
    // A grant after unmount must not open a recording graph.
    expect(capture.cancel).toHaveBeenCalledTimes(1);

    await act(async () => {
      grantMic();
      await Promise.resolve();
    });

    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
  });
});
