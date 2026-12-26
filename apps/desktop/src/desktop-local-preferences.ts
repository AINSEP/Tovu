import { readPreferenceValue, writePreferenceValue } from "@jini-ai/desktop-host/electron/preferences";
import { readJsonFile, withFileLock, writeJsonFileAtomic } from "./durable-json-file.ts";

export type LocalPreference = "desktopAutomation" | "localFailureRecords";
export const LOCAL_PREFERENCE_TITLES: Record<LocalPreference, string> = {
  desktopAutomation: "Desktop automation",
  localFailureRecords: "Keep local failure records",
};

const file = { read: readJsonFile, withLock: withFileLock, writeAtomic: writeJsonFileAtomic };

export function readLocalPreference({ preferencePath, key }: { preferencePath: string; key: LocalPreference }, _optional = {}): boolean {
  return readPreferenceValue({ file, filePath: preferencePath, key, parse: ({ value }) => value !== false, fallback: true });
}

export function writeLocalPreference({ preferencePath, key, enabled }: { preferencePath: string; key: LocalPreference; enabled: boolean }, _optional = {}): void {
  writePreferenceValue({ file, filePath: preferencePath, key, value: enabled });
}

export const DEFAULT_DESKTOP_AUTOMATION_PORT = 47623;
const PORT_SWITCH = "remote-debugging-port";
type DebugSwitches = {
  hasSwitch(name: string): boolean;
  removeSwitch(name: string): void;
  appendSwitch(name: string, value: string): void;
};

/** Electron binds this listener to IPv4 loopback and treats a bind failure as nonfatal. */
export function configureDesktopAutomation({ commandLine, enabled }: { commandLine: DebugSwitches; enabled: boolean }, _optional = {}): void {
  commandLine.removeSwitch("remote-debugging-address");
  // An explicit port is an override for this launch, including when the saved default is off.
  if (commandLine.hasSwitch(PORT_SWITCH) || !enabled) return;
  commandLine.appendSwitch(PORT_SWITCH, String(DEFAULT_DESKTOP_AUTOMATION_PORT));
}
