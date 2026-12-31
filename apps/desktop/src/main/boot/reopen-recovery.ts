/**
 * @file A reopen (`open -a`, a Dock click) of an app that is running but shows nothing. A quit hides
 * every window and the Dock icon before it knows it will finish; if a page then refuses to unload,
 * the process stays with its windows hidden, and the per-mode reopen handlers see windows and do
 * nothing. This gives those windows back, or starts again when the quit left none.
 */
import type { QuitPhase } from "@jini-ai/desktop-host/shutdown";
import { describeActivation } from "./own-server-boot.ts";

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
  const phase = ports.quitPhase();
  if (phase === "draining") return;
  const readWindows = () => ports.appWindows().filter((window) => !window.isDestroyed());
  if (phase === "drained" && readWindows().length === 0) {
    // Everything is shut down but the process never exited: only a fresh one can open a window.
    ports.relaunch();
    return;
  }
  await ports.showDockIcon();
  // Quit or a window close can arrive while Electron is showing the Dock icon.
  if (ports.quitPhase() !== phase) return;
  const windows = readWindows();
  if (phase === "drained" && windows.length === 0) return ports.relaunch();
  // Shown, never reloaded: a window whose page refused to unload still holds its unsaved edits.
  showWindows({ windows });
  ports.focusApp();
}

/** The one host object this needs: Electron's `app` satisfies it. */
export interface ReopenApp {
  dock?: { show: () => Promise<void> } | undefined;
  focus: (options: { steal: boolean }) => void;
  relaunch: () => void;
  exit: (code: number) => void;
  on: (event: "activate", listener: () => void) => unknown;
}

/**
 * Tracks the app windows as they open, and registers the two `activate` handlers: the log line and
 * the recovery. Registered at load, ahead of every boot mode's
 * own `activate`, so it also reports a boot that never got as far as registering one, and reads the
 * windows before a reopen adds one.
 */
export function createAppReopen<W extends ReopenWindow & { once: (event: "closed", listener: () => void) => unknown }>({ app, quitPhase, windowCount }: {
  app: ReopenApp; quitPhase: () => QuitPhase; windowCount: () => number;
}, { selftest = false, reportError = ({ error }) => console.error("Could not reopen the app.", error) }: {
  selftest?: boolean; reportError?: (required: { error: unknown }) => void;
} = {}): { track: (required: { window: W }) => void } {
  const windows = new Set<W>();
  const ports: ReopenPorts = {
    appWindows: () => [...windows], quitPhase,
    showDockIcon: async () => { await app.dock?.show(); },
    focusApp: () => app.focus({ steal: true }),
    relaunch: () => { app.relaunch(); app.exit(0); },
  };
  app.on("activate", () => console.log(describeActivation({ windowCount: windowCount(), quitPhase: quitPhase() })));
  // Before the first window, boot may be stuck before it registers a mode's activate handler.
  // Once a window has opened, a deliberate close or a site picker can leave the app empty.
  let opened = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  function watchBoot(): void {
    if (opened || deadline || quitPhase() !== "idle" || windowCount() !== 0) return;
    deadline = setTimeout(() => {
      deadline = undefined;
      if (quitPhase() === "idle" && windowCount() === 0) {
        reportError({ error: new Error("Tovu could not open a window. Quit Tovu and open it again.") });
      }
    }, 30_000);
  }
  // The self-test hides its windows on purpose.
  if (!selftest) app.on("activate", () => {
    watchBoot();
    reopenApp({ ports }).catch((error: unknown) => {
      clearTimeout(deadline);
      deadline = undefined;
      reportError({ error });
    });
  });
  return {
    track: ({ window }) => {
      opened = true;
      clearTimeout(deadline);
      windows.add(window);
      window.once("closed", () => windows.delete(window));
    },
  };
}
