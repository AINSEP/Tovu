/**
 * @file Tovu's product values for the desktop speech feature, injected into
 * `@jini-ai/voice/desktop` by `main/index.ts`. Values only: the IPC wiring,
 * the lazy port choice and the native macOS adapters live in Jini.
 *
 * `"tovu:speech"` is the IPC namespace `preload-speech.cts`'s renderer bridge calls; the two must
 * match (`preload-speech.test.ts`, `preload/preload.test.ts`).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NativeSpeechHost } from "@jini-ai/voice/desktop";
import type { MacSpeechHost, MacTranscriberMessages } from "@jini-ai/voice/macos";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const SPEECH_CHANNEL_NAMESPACE = "tovu:speech";
const HELPER_BINARY_NAME = "tovu-speech-helper";
// The Jini helper takes an explicit locale and has a non-prompting availability probe.
// Keep its cache separate so an existing legacy executable cannot bypass that protocol.
// Resolved from THIS module's own directory (`src/speech/`), where the cache has always lived.

// Voice separates protocols by Swift source hash under this stable parent directory.
export const DEFAULT_BINARY_PATH = path.join(dirname, ".build", HELPER_BINARY_NAME);

/** The installed app archive is read-only; Jini stages its Swift source next to this binary. */
export function packagedSpeechHelperBinaryPath({ userDataDir }: { userDataDir: string }, _optional = {}): string {
  // Voice doesn't export its package.json. Resolve its installed entry first to find the matching manifest.

  // That version lookup is gone: Voice now puts its Swift source hash in the helper's path itself.

  // userData survives updates, and Jini reuses any existing binary at the configured path.

  // The source hash keeps that reuse safe, so this parent directory can stay the same across versions.
  return path.join(userDataDir, "speech", HELPER_BINARY_NAME);
}
export const macTranscriberMessages: MacTranscriberMessages = {
  compilerMissing: "swiftc-not-found: no Swift toolchain on this machine",
  compilerFailed: ({ stderr }) => `swiftc-failed: ${stderr || "unknown compiler error"}`,
  // Never echo stdout: on the transcribe path it can hold the spoken text, and failures are now reported.
  invalidOutput: ({ stdout }) => `tovu speech: helper printed non-JSON output (${stdout.length} chars)`,
  cannotTranscribe: ({ reason }) => `tovu speech: cannot transcribe (${reason})`,
  recognitionFailed: ({ reason }) => `tovu speech: recognition failed (${reason})`,
};
export const SPEECH_HOST: NativeSpeechHost & MacSpeechHost = {
  channelNamespace: SPEECH_CHANNEL_NAMESPACE,
  messages: {
    senderRefused: "tovu:speech: refused — the sender is not a page this app serves.",
    invalidRate: "tovu:speech:transcribe: sampleRate must be a whole number of Hz from 8000 to 192000.",
    invalidSamples: "tovu:speech:transcribe: samples must be a Float32Array or an array of finite numbers.",
    missingSenderGuard: "registerSpeechIpc: isTrustedSender is required — without it every page could reach the recognizer.",
    tooManySamples: ({ maxSamples }) => `tovu:speech:transcribe: at most ${maxSamples} samples per recording.`,
  },
  transcriptionMessages: {
    unsupportedPlatform: ({ platform }) => `unsupported-platform:${platform}`,
    unavailable: ({ reason }) => `tovu speech: transcription unavailable (${reason})`,
  },
  mac: { binaryPath: DEFAULT_BINARY_PATH, messages: macTranscriberMessages, tempFilePrefix: "tovu-speech-" },
};
