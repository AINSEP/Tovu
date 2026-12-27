import { homedir } from "node:os";
import { resolveSiteKeyId, siteKeySources } from "#src/features/webhooks/site-key-read-bindings";
import { inspectSiteKeyMaterial, type SiteKeyStatus } from "#src/features/webhooks/keyring.env";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";

/**
 * @file The LOCAL-mode counterpart to `runProductionReadinessGateOrExit()`: a server booted with
 * no usable integrations site key says so, once, on its own terminal.
 *
 * ## Why local mode had nothing
 *
 * `boot-readiness-gate.ts` already refuses to boot in PRODUCTION when
 * `inspectSiteKeyMaterial().active` is false. In local mode it returns immediately, which is
 * correct — a developer machine must be able to boot without a key, and refusing would be
 * unrecoverable (the admin Secrets page that generates one lives behind this very boot). But
 * "don't refuse" was implemented as "don't mention it", and that silence is the defect.
 *
 * 2026-09-18: the desktop shell was launched with `electron .` from `apps/desktop` instead of
 * `npm run desktop` from the repo root, so `.env` was never loaded and every site server it
 * spawned inherited an environment with no key. Listing credentials and editing content worked
 * fine. Hours later a hosted deploy failed with an opaque `500 INTERNAL_ERROR` from
 * `custom_credential_make_request`, and an agent spent a long time chasing a network fault that
 * did not exist. The real cause was one line in a daemon log, produced at USE time, that nobody
 * was reading.
 *
 * The desktop shell now detects this in its own process and shows a banner
 * (the desktop site-key boot guard). This function is the same detection for the OTHER
 * launcher — `npm run dev`, and a packaged `tovu serve` — where there is no shell to put a banner
 * in. It is a log line, and a log line is admittedly the weaker surface; its job is to be at BOOT,
 * beside everything else a developer reads while a server starts, rather than hours later beside a
 * failing request.
 *
 * ## What it does not do
 *
 * Never throws, never exits, never changes what boots. A missing key is recoverable and the app is
 * what recovers it. And it never reads or prints key material — {@link SiteKeyStatus} carries a
 * one-way fingerprint at most, and this file only ever reads its boolean and path fields.
 */

/** The reader and the writer, injected so this is testable without a real environment, a real
 *  `~/.tovu`, or a captured console. */
interface SiteKeyBootNoticeDeps {
  /** Defaults to `inspectSiteKeyMaterial` — the SAME function the admin Secrets page reports and
   *  the production gate checks, so these three can never disagree about what "has a key" means. */
  inspect?: () => SiteKeyStatus;
  /** Defaults to `resolveRuntimeMode`. */
  mode?: () => "production" | "local";
  /** Defaults to `console.warn`. One call per line. */
  log?: (line: string) => void;
  /** Source for the `TOVU_SITE_KEY_NOTICE` switch below. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The served site's directory. Its `.site-meta.json` names the per-site key file a fresh local
   *  site keeps its key in; without it only the env var and the legacy shared file are checked, so a
   *  site whose key is per-site would be reported as having none (a false alarm). */
  siteDir?: string;
}

/**
 * Warns on this server's terminal when it booted without usable site-key material.
 *
 * Call from a top-level boot path, AFTER `ensureSiteKeyForBoot()` (which mints a fresh local
 * site's per-site key) and with that site's `siteDir` — called before it, or without the site, a
 * brand-new `tovu init` site warned "no key file at ." on its first boot. Inert in
 * production, where that gate has already refused to boot at all for this exact condition —
 * running both would print a warning immediately before an exit.
 *
 * @throws never. A probe that fails is reported as "cannot tell", not propagated onto the boot path.
 * @complexity O(1) plus at most one small file read inside `inspect`.
 */
export function warnIfNoSiteKeyAtBoot(deps: SiteKeyBootNoticeDeps = {}): void {
  // npm-start-just-works-plan-2026-09-24 decision 6: `development/scripts/start.mjs` sets this
  // to exactly `"off"` once it has either printed its own one-line key notice or confirmed a key
  // is active, so this function never doubles that up with its own longer wall underneath it. Any
  // OTHER value (including unset) leaves this function's own behavior untouched — this is a single
  // exact-match switch, not a general "truthy" flag, so a stray `TOVU_SITE_KEY_NOTICE=1` a future
  // caller sets for some other reason can never accidentally silence this wall.
  const env = deps.env ?? process.env;
  const quiet = env.TOVU_SITE_KEY_NOTICE === "off";

  const mode = (deps.mode ?? resolveRuntimeMode)();
  if (quiet || mode === "production") return;

  const log = deps.log ?? ((line: string) => console.warn(line));
  let status: SiteKeyStatus;
  try {
    status = deps.inspect ? deps.inspect() : inspectLocalSiteKey({ mode, env, siteDir: deps.siteDir });
  } catch (error) {
    // Reported rather than rethrown: this runs on the boot path, and "I could not check" is still
    // worth saying out loud — it is the same class of surprise as "there is no key".
    safely({ log, lines: [`[site-key] could not determine whether this server has usable site key material. Cause: ${describeErrorForLog({ err: error })}`] });
    return;
  }
  if (status.active) return;

  safely({ log, lines: siteKeyBootNoticeLines(status) });
}

/** The same ordered sources the composition root's keyrings read — including this site's own
 *  per-site file — so the notice can never disagree with what the server will actually use. */
function inspectLocalSiteKey(input: { mode: "production" | "local"; env: NodeJS.ProcessEnv; siteDir: string | undefined }): SiteKeyStatus {
  const siteKeyId = input.siteDir ? resolveSiteKeyId({ siteDir: input.siteDir }) : undefined;
  const sources = siteKeySources({ mode: input.mode, env: input.env, home: homedir(), cwd: process.cwd(), siteKeyId });
  return inspectSiteKeyMaterial({ sources }, { env: () => input.env });
}

/** Writes the notice, tolerating a sink that throws — a dead stderr must not take the boot down. */
function safely({ log, lines }: { log: (line: string) => void; lines: readonly string[] }, _optional = {}): void {
  try {
    for (const line of lines) log(line);
  } catch {
    /* nothing here is worth failing a boot over */
  }
}

/**
 * The warning, as lines. Exported for its test, and separate from the emitter so the wording is
 * assertable without capturing a console.
 *
 * Every path and variable name is read from the STATUS, so this can never name a different file
 * than the one that was actually checked. Nothing here reads key material.
 */
export function siteKeyBootNoticeLines(status: SiteKeyStatus): readonly string[] {
  const keyPath = status.keyFilePath.trim();
  // An environment-only probe has no file target. Give recovery instructions that also work
  // from an installed desktop app, where there is no source checkout or launcher command.
  const file = keyPath && keyPath !== "." ? `key file at ${keyPath}` : undefined;
  const source = status.source === "env"
    ? `${status.envVarName ?? "TOVU_SITE_KEY"} environment variable` : file ?? "configured key file";
  const cause = status.invalid
    ? `the ${source} is present but not usable (${status.reason ?? "unreadable"})`
    : `TOVU_SITE_KEY is not set and there is no ${file ?? "configured key file"}`;

  return [
    "",
    "  ⚠  THIS SERVER HAS NO USABLE SITE KEY",
    `     ${cause}.`,
    "",
    "     It will serve pages and list credentials normally. Anything that READS a stored",
    "     credential — a deploy, a saved API key, a custom credential request — will fail,",
    "     far from this cause.",
    "",
    ...(file ? [
      "     If this was started by the desktop app: quit it and relaunch with `npm run desktop`",
      "     from the REPO ROOT. Only that launcher loads the repo's .env; `electron .` inside",
      "     apps/desktop does not.",
      "     If this is `npm run dev`: that launcher DOES load .env — check the file actually",
      "     defines TOVU_SITE_KEY.",
      `     Otherwise restore the original site key at ${keyPath}, or set TOVU_SITE_KEY.`,
    ] : [
      "     Open Settings → Secrets to check this site's key.",
      "     Restore the original key before using credentials already saved for this site.",
    ]),
    "     New local sites create their own site key automatically when they start.",
    "",
    "     Credentials already stored are sealed under whatever key was in place when they were",
    "     saved. Generating a new key will not recover them.",
    "",
  ];
}
