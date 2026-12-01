/** The desktop speech bridge also identifies local execution in Settings.
 * Keep this capability reader while the recording UI is paused. */
import type { SpeechBridge } from "@jini-ai/core/contracts/speech-transcription";

/** The bridge `preload-speech.cts` exposes via `contextBridge.exposeInMainWorld("tovuVoice", ...)`; its wire shape is Jini's shared `SpeechBridge` contract, the same one the desktop shell implements. */
export type VoiceInputPort = SpeechBridge;

declare global {
  interface Window {
    /** Present only inside the Electron desktop shell — see this file's own header. */
    tovuVoice?: VoiceInputPort;
  }
}

/**
 * Resolves the voice input port for the current runtime.
 *
 * @param required.targetWindow - Injected so a test can simulate either runtime without touching the real
 *   `window` global. A real caller passes `undefined` (rather than defaulting to `window`, per this
 *   repo's style rule that a default parameter costs a complexity point).
 * @returns The real port when running inside the desktop shell, `null` in a plain browser tab.
 * @complexity Time/space: O(1).
 */
export function getVoiceInputPort({ targetWindow }: { targetWindow: Window | undefined }, _options = {}): VoiceInputPort | null {
  if (targetWindow !== undefined) return targetWindow?.tovuVoice ?? null;
  return typeof window === "undefined" ? null : (window.tovuVoice ?? null);
}
