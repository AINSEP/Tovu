/**
 * @file A reopen (`open -a`, a Dock click) of an app that is running but shows nothing. A quit hides
 * every window and the Dock icon before it knows it will finish; if a page then refuses to unload,
 * the process stays with its windows hidden, and the per-mode reopen handlers see windows and do
 * nothing. This gives those windows back, or starts again when the quit left none.
 */
import type { QuitPhase } from "@jini-ai/desktop-host/shutdown";

/** The calls made on an app window; Electron's `BrowserWindow` satisfies it. */
export interface ReopenWindow {
  isDestroyed: () => boolean;
  isMinimized: () => boolean;
  restore: () => void;
  show: () => void;
  focus: () => void;
}

export interface ReopenPorts {
  /** App windows only; hidden capture windows must stay hidden. */
  appWindows: () => ReopenWindow[];
  quitPhase: () => QuitPhase;
  showDockIcon: () => Promise<void>;
  focusApp: () => void;
  relaunch: () => void;
}

function showWindows({ windows }: { windows: ReopenWindow[] }): void {
  for (const window of windows) {
    if (window.isMinimized()) window.restore();
    window.show();
  }
  windows.at(-1)?.focus();
}

/** @complexity O(n) app windows. */
export async function reopenApp({ ports }: { ports: ReopenPorts }, _optional = {}): Promise<void> {
  // A drain in progress has its own deadline; showing windows now would offer sites that are stopping.
  if (ports.quitPhase() === "draining") return;
  const windows = ports.appWindows().filter((window) => !window.isDestroyed());
  if (windows.length === 0 && ports.quitPhase() === "drained") {
    // Everything is shut down but the process never exited: only a fresh one can open a window.
    ports.relaunch();
    return;
  }
  await ports.showDockIcon();
  // Shown, never reloaded: a window whose page refused to unload still holds its unsaved edits.
  showWindows({ windows });
  ports.focusApp();
}
