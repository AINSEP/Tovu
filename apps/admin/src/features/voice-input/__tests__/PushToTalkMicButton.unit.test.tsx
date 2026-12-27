import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SPACE_HOLD_TO_TALK_MS, type PushToTalkCapture, type VoiceInputSource } from "@jini-ai/voice";

import { PushToTalkMicButton } from "../PushToTalkMicButton";
import type { VoiceInputPort } from "../voice-input-port";

/**
 * @file Renders `PushToTalkMicButton` against fake ports and captures injected through its
 * `createSource` prop. No real Electron preload, microphone, or `AudioContext` is touched here.
 * The gesture, timeout and failure logging belong to `@jini-ai/voice` and are tested there.
 */

function fakePort(overrides: Partial<VoiceInputPort> = {}): VoiceInputPort {
  return { isAvailable: vi.fn().mockResolvedValue({ available: true }), transcribe: vi.fn().mockResolvedValue({ text: "", elapsedMs: 0 }), ...overrides };
}

function fakeCapture(overrides: Partial<PushToTalkCapture> = {}): PushToTalkCapture {
  return { start: vi.fn().mockResolvedValue(undefined), cancel: vi.fn().mockResolvedValue(undefined), stopAndTranscribe: vi.fn().mockResolvedValue({ text: "", elapsedMs: 0 }), ...overrides };
}

/** Pairs the port's own availability answer with a fake microphone. */
function sourceWith(capture: PushToTalkCapture = fakeCapture()) {
  return (bridge: VoiceInputPort): VoiceInputSource => ({ isAvailable: () => bridge.isAvailable(), createCapture: () => capture });
}

/** A real mouse, pen or touch press. Synthetic events default to a non-primary pointer, which is ignored. */
const PRIMARY = { bubbles: true, isPrimary: true, button: 0 };

describe("PushToTalkMicButton", () => {
  it("renders nothing while the availability probe is in flight", () => {
    const port = fakePort({ isAvailable: () => new Promise(() => {}) });
    const { container } = render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={port} createSource={sourceWith()} />);
    expect(container).toBeEmptyDOMElement();
  });

  // BEHAVIOR CHANGE (deliberate): this component previously rendered NOTHING whenever voice input
  // was unavailable. It now renders a disabled button carrying the reason, because a control that
  // is simply absent reads as a missing feature rather than an unavailable one. The in-flight probe
  // still renders nothing.
  it("renders a disabled button carrying the port's own reason when it reports itself unavailable", async () => {
    const port = fakePort({ isAvailable: vi.fn().mockResolvedValue({ available: false, reason: "unsupported-platform:win32" }) });
    render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={port} createSource={sourceWith()} />);

    const button = await screen.findByRole("button", {
      name: "Voice input needs macOS — on-device transcription is not available here.",
    });
    expect(button).toBeDisabled();
    expect(button.className).toContain("jini-push-to-talk--unavailable");
  });

  it("renders the same disabled button in a plain browser tab, saying the desktop app is needed", async () => {
    render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={null} />);

    const button = await screen.findByRole("button", {
      name: "Voice input needs the Tovu desktop app — transcription runs on your Mac, never in the cloud.",
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", button.getAttribute("aria-label"));
    // Web Speech is NOT wired here on purpose: it uploads audio to a third party, which is the
    // opposite of what the on-device path exists for. The button says so instead of doing it.
    expect(button.className).toContain("jini-push-to-talk--unavailable");
  });

  it("never starts a capture from the unavailable button, even if a click gets through", async () => {
    const capture = fakeCapture();
    render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={null} createSource={sourceWith(capture)} />);
    const button = await screen.findByRole("button");

    await act(async () => {
      button.dispatchEvent(new PointerEvent("pointerdown", PRIMARY));
    });

    expect(capture.start).not.toHaveBeenCalled();
  });

  it("renders the mic button once availability is confirmed, not in the recording visual state", async () => {
    render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={fakePort()} createSource={sourceWith()} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.className).not.toContain("jini-push-to-talk--recording");
  });

  it("shows the unmistakable recording state after pointerdown, and clears it after pointerup with the transcript delivered", async () => {
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue({ text: "publish the homepage", elapsedMs: 0 }) });
    const onTranscript = vi.fn();
    render(<PushToTalkMicButton onTranscript={onTranscript} voicePort={fakePort()} createSource={sourceWith(capture)} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });

    await act(async () => {
      button.dispatchEvent(new PointerEvent("pointerdown", PRIMARY));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("button").className).toContain("jini-push-to-talk--recording");
    expect(screen.getByRole("button", { name: "Recording — release to insert" })).toBeInTheDocument();

    await act(async () => {
      screen.getByRole("button").dispatchEvent(new PointerEvent("pointerup", PRIMARY));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false"));
    expect(onTranscript).toHaveBeenCalledWith("publish the homepage");
  });

  it("pointerleave stops a recording just like pointerup — a drag off the button never leaves the mic live", async () => {
    const capture = fakeCapture();
    render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={fakePort()} createSource={sourceWith(capture)} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });

    await act(async () => {
      button.dispatchEvent(new PointerEvent("pointerdown", PRIMARY));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true"));

    await act(async () => {
      // React synthesizes its non-bubbling `onPointerLeave` from the native, bubbling `pointerout`
      // event (the same "over/out pair" delegation it uses for `onMouseLeave`) — dispatching a raw
      // `pointerleave` here would never reach the delegated listener at all.
      screen.getByRole("button").dispatchEvent(new PointerEvent("pointerout", PRIMARY));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false"));
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
  });

  it("pointerleave cannot stop a Space hold, even after a pointerdown during recording", async () => {
    const capture = fakeCapture();
    render(
      <div className="jini-composer">
        <textarea className="jini-composer-input" />
        <PushToTalkMicButton onTranscript={vi.fn()} voicePort={fakePort()} createSource={sourceWith(capture)} />
      </div>,
    );
    const button = await screen.findByRole("button", { name: "Hold to talk" });
    const textarea = screen.getByRole("textbox");

    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.keyDown(textarea, { key: " " });
        vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS);
      });
      expect(button).toHaveAttribute("aria-pressed", "true");
      fireEvent.pointerDown(button, PRIMARY);
      fireEvent.pointerOut(button, PRIMARY);
      expect(button).toHaveAttribute("aria-pressed", "true");
      expect(capture.stopAndTranscribe).not.toHaveBeenCalled();

      await act(async () => { fireEvent.keyUp(textarea, { key: " " }); });
      expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a pointer hold with the primary button and ends it with the same pointer", async () => {
    const capture = fakeCapture();
    render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={fakePort()} createSource={sourceWith(capture)} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });

    button.dispatchEvent(new PointerEvent("pointerdown", { ...PRIMARY, pointerId: 1, button: 2 }));
    expect(capture.start).not.toHaveBeenCalled();

    await act(async () => { button.dispatchEvent(new PointerEvent("pointerdown", { ...PRIMARY, pointerId: 1, button: 0 })); });
    expect(button).toHaveAttribute("aria-pressed", "true");

    button.dispatchEvent(new PointerEvent("pointerdown", { ...PRIMARY, pointerId: 2, button: 0 }));
    button.dispatchEvent(new PointerEvent("pointerup", { ...PRIMARY, pointerId: 2, button: 0 }));
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(button).toHaveAttribute("aria-pressed", "true");

    await act(async () => { button.dispatchEvent(new PointerEvent("pointerup", { ...PRIMARY, pointerId: 1, button: 0 })); });
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute("aria-pressed", "false");
  });

  it("pointercancel stops a recording too — a cancelled pointer (touch scroll, system gesture) never leaves the mic live", async () => {
    const capture = fakeCapture();
    render(<PushToTalkMicButton onTranscript={vi.fn()} voicePort={fakePort()} createSource={sourceWith(capture)} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });

    await act(async () => {
      button.dispatchEvent(new PointerEvent("pointerdown", PRIMARY));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true"));

    await act(async () => {
      screen.getByRole("button").dispatchEvent(new PointerEvent("pointercancel", PRIMARY));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false"));
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
  });

});
