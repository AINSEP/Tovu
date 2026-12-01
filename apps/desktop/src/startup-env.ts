/**
 * @file The shell's launch-time environment decisions, extracted from `main.ts` (the Electron
 * composition root) so they are verified directly: which boot mode a launch opens, how a site's
 * `tovu serve` runs, which site dirs were pinned, and whether a failure can show a dialog.
 * Every function takes the environment as an argument; `main.ts` passes `process.env` once.
 */
/** Supported CLI invocation modes, shared by launch decisions and spawn plans. */
export type CliMode = "source" | "compiled";
/** The environment slice these decisions read. */
export type StartupEnv = Readonly<Record<string, string | undefined>>;

/**
 * `true` when this launch should open the sites home Projects screen (boot mode 0) rather than a site
 * directly. Default since 2026-09-06 — the whole point of the port — but three things must keep
 * bypassing it unconditionally, because they each name a single destination directly and exist
 * specifically for automation/attach workflows that have no use for a project picker:
 *
 * - `TOVU_DESKTOP_URL` (attach mode).
 * - `TOVU_DESKTOP_SITE_DIR` / `TOVU_DESKTOP_SITE_DIRS` (own-server, pinned to specific dir(s)) —
 *   this is what keeps every existing `TOVU_DESKTOP_SITE_DIR`-driven E2E spec and any real
 *   automation untouched by this flip.
 *
 * An explicit `TOVU_DESKTOP_UI=runner` still opts in outright, unconditionally, matching this
 * function's pre-flip behavior exactly (kept for anyone who has that set alongside one of the
 * above, historically to force the sites home UI over a pinned site dir — that ordering is preserved:
 * explicit `runner` is checked, and returns, before any bypass condition below).
 */
export function sitesUiRequested({ env }: { env: StartupEnv }, _optional = {}): boolean {
  if (env.TOVU_DESKTOP_UI?.trim() === "runner") return true;
  const bypassesFrontPage =
    Boolean(env.TOVU_DESKTOP_URL?.trim()) ||
    Boolean(env.TOVU_DESKTOP_SITE_DIR?.trim()) ||
    explicitStartupSiteDirs({ env }) !== null;
  return !bypassesFrontPage;
}

/** `"source"` (default) or `"compiled"` — see `main.ts`'s own header. Read once at module load,
 *  same convention as every other `TOVU_DESKTOP_*` env var (parsed in `main.ts`, passed down as a
 *  plain argument, never read directly by `tovu-server.ts`/`site-dir-store.ts`). */
export function resolveCliMode({ env, defaultCliMode }: { env: StartupEnv; defaultCliMode: CliMode }, _optional = {}): CliMode {
  const explicit = env.TOVU_DESKTOP_CLI_MODE?.trim();
  if (explicit === "compiled" || explicit === "source") return explicit;
  // `"source"` in a checkout — unchanged, including for a garbage value, which still falls through
  // to the default exactly as the old ternary did. `"compiled"` when packaged, where no TypeScript
  // source and no `tsx` ship; see `packaged-paths.ts`.
  return defaultCliMode;
}

/** `TOVU_DESKTOP_SITE_DIRS`, split and trimmed — `null` when unset, so callers fall back to the
 *  single pinned site directory. */
export function explicitStartupSiteDirs({ env }: { env: StartupEnv }, _optional = {}): string[] | null {
  const raw = env.TOVU_DESKTOP_SITE_DIRS?.trim();
  if (!raw) return null;
  return raw.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

/**
 * `true` when this launch named its site dir(s) directly via env var rather than through the
 * interactive picker — `TOVU_DESKTOP_SITE_DIR`/`TOVU_DESKTOP_SITE_DIRS`, documented at the top of
 * `main.ts` as "chiefly for verification/automation". `main.ts`'s `reportBootFailure` uses this to decide
 * whether a boot failure may show a blocking native dialog at all: measured live (2026-09-06), a
 * `dialog.showErrorBox` shown from one of these launches — no interactive user to dismiss it — left
 * the whole Electron process hung indefinitely rather than exiting, defeating the entire point of a
 * "fail fast" policy for an automation-facing arm. An interactive picker failure still gets the
 * dialog, because a human is at the keyboard there to see and dismiss it.
 */
export function isUnattendedSiteLaunch({ env }: { env: StartupEnv }, _optional = {}): boolean {
  return Boolean(env.TOVU_DESKTOP_SITE_DIR?.trim()) || explicitStartupSiteDirs({ env }) !== null;
}
