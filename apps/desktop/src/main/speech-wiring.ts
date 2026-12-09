import path from "node:path";

import { packagedSpeechHelperBinaryPath, SPEECH_HOST } from "../speech/speech-host-config.ts";

export function speechHostFor(
  { isPackaged, userDataDir }: { isPackaged: boolean; userDataDir: string },
  _optional = {},
): typeof SPEECH_HOST {
  if (!isPackaged) return SPEECH_HOST;
  // Jini stages ASAR source next to the host's configured binary, not next to a binaryPath override.
  return { ...SPEECH_HOST, mac: { ...SPEECH_HOST.mac, binaryPath: packagedSpeechHelperBinaryPath({ userDataDir }) } };
}

export function speechPreloadPathFor({ desktopRoot }: { desktopRoot: string }, _optional = {}): string {
  return path.join(desktopRoot, "dist", "speech", "preload-speech.cjs");
}
