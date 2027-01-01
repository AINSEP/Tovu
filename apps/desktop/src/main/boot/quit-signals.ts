import { routeQuitSignals } from "@jini-ai/desktop-host/shutdown";

/**
 * Route termination signals into `app.quit()`'s graceful drain — see `boot-sequence.ts`'s
 * `runDesktopBoot` for why this runs first and not at module load.
 * The Electron 43/macOS probe reproduced duplicate SIGTERM delivery from npm/electron launchers.
 * SIG_DFL on the second copy killed the drain while detached children survived. Persistent
 * listeners absorb duplicates; the deadline leaves remaining registry rows for orphan recovery.
 */
export function armQuitSignals({ app, deadlineMs }: { app: Pick<Electron.App, "quit" | "exit">; deadlineMs: number }): void {
  routeQuitSignals({
    processLike: { on: ({ signal, listener }) => process.on(signal, listener) },
    quit: () => app.quit(),
    forceExit: () => app.exit(1),
    deadlineMs,
  });
}
