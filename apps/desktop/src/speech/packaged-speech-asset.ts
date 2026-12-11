/**
 * @file Packaged-archive check for macOS dictation. The packaged main process reads voice's
 * published Swift source from inside app.asar, stages it under userData and compiles it with
 * `swiftc` on first use (`main/speech-wiring.ts`). A `files:` filter in `electron-builder.yml` that
 * drops the `.swift` asset while voice's JavaScript still ships leaves the app starting normally,
 * with dictation reporting "Could not read the bundled Swift speech helper" on every Mac. The
 * import-closure audit cannot see a non-JavaScript asset, so `scripts/verify-staged-closure.ts`
 * runs this against the extracted archive.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const SPEECH_HELPER_EXPORT = "@jini-ai/voice/macos/speech-helper.swift";

/**
 * Resolve the helper the way the packaged main entry does and report it if it is absent.
 * @param input.appRoot the extracted app.asar root (or the desktop checkout, which has the same shape).
 * @returns one problem line per failure; empty when the asset ships.
 * @complexity O(depth) package lookups.
 */
export function packagedSpeechHelperFailures({ appRoot }: { appRoot: string }, _optional = {}): string[] {
  const missing = `speech-helper: ${SPEECH_HELPER_EXPORT} is missing from app.asar, so macOS dictation cannot compile its helper`;
  let resolved: string;
  try {
    resolved = createRequire(path.join(appRoot, "src", "main", "index.ts")).resolve(SPEECH_HELPER_EXPORT);
  } catch (error) {
    return [`${missing} (${(error as Error).message.split("\n")[0]})`];
  }
  return existsSync(resolved) ? [] : [`${missing} (resolved ${resolved})`];
}
