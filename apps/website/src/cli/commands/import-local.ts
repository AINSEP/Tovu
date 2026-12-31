import type { CopyImportView } from "#src/features/site-backup/site-copy";
import { endOnce, startOperation, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createJsonConsoleLogger } from "@jini-ai/core/primitives";
import { bindProcessIncidents } from "#src/server/runtime/composition/error-reporter";
import { bindProcessIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { processBuildConstants } from "#src/server/runtime/composition/build-constants";
import type { SiteImportSource, SiteImportView } from "@jini-ai/core/contracts/site/site-import-history";
import { randomBytes } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { FileLockTimeoutError } from "@jini-ai/core/contracts/runtime";
import { parseRequestObject, readStdinRequestLine, type RequestLineStream } from "@jini-ai/cli";
import { leaveSavedKeysOut } from "@jini-ai/devops/backup/site/saved-keys";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { ImportHistoryUnavailable } from "@jini-ai/devops/backup/site/import-index/errors";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";
import { type SiteImportBackend } from "@jini-ai/devops/backup/site/import-backend";
import { createSitesWorkspace, ValidationError, type SitesWorkspace } from "#src/platform/site-dir/index";
import { composeSiteImportBackend } from "#src/server/runtime/composition/site-import-backend";

/** One local operator with one registry folder: this host has no accounts and no site of its own. */
const LOCAL_PRINCIPAL = "local-operator";
const LOCAL_WORKSPACE = "local";

const IMPORT_BUSY = "Another import is still running. Wait for it to finish, then try again. No website was created.";
const NOT_A_ZIP = "That file is not a usable .tovu.zip. It is damaged, cut short, or not a zip file. No website was created.";

export interface ImportLocalResult { dir: string; name: string; siteId: string; warnings: readonly string[] }
interface ImportLocalRequest { file?: string; url?: string; tidy?: true; choice?: "new"; importId?: string }

const MAX_REQUEST_BYTES = 16 * 1024;
const STOPPED = "The import was stopped. No website was created.";

/**
 * `tovu import-local`: makes a NEW site from a .tovu.zip or share link with no running server, for
 * the desktop app. The same backend the admin routes serve does the verification, staging, restore
 * and rollback; this only supplies what those routes get from a session.
 *
 * The request arrives as the first line of bounded stdin, because a share link's token must not
 * become argv. The desktop keeps stdin open afterwards and closes it to stop the import: that works
 * on every platform and also fires when the app crashes. `{"tidy":true}` only clears leftovers.
 *
 * Bytes: the verifier takes a whole buffered archive (300 MiB cap, refused before any read here),
 * so this runs in its own short-lived process rather than the app's. Peak memory is the archive
 * plus its expanded files, both capped by `SHARE_LIMITS`, and is gone when the process exits.
 *
 * @returns the new site, or `null` for a tidy request or a pending choice.
 * @throws {ValidationError} for an unusable request or an archive the importer refuses, in its words.
 * @complexity O(archive bytes + expanded bytes); two reads of the archive and one private copy.
 */
export async function runImportLocalCommand(
  _required: Record<string, never> = {},
  optional: {
    readRequest?: () => Promise<string>;
    workspace?: SitesWorkspace;
    backend?: SiteImportBackend;
    reporter?: Pick<ErrorReporter, "record">;
    observability?: ObservabilityPort;
    mintOwnerPassword?: () => string;
    writeStdout?: (text: string) => void;
    /** Aborts the import; the backend then removes its stage and any half-made site, as for any failure. */
    signal?: AbortSignal;
  } = {},
): Promise<ImportLocalResult | null> {
  const stop = new AbortController();
  const text = await (optional.readRequest ?? (() => readRequestLine({ input: process.stdin, stop })))();
  const request = parseRequest({ text });
  const workspace = optional.workspace ?? createSitesWorkspace({});
  const reporter = optional.reporter ?? bindProcessIncidents({
    logger: createJsonConsoleLogger({ event: "site.import" }, { prefix: "[import-local]" }), clock: { nowMs: Date.now }, versions: processBuildConstants(),
  }).reporter;
  // The import backend's module-load bindings (database import) report through this.
  bindProcessIncidentReporter({ reporter });
  const errors = { reporter, observability: optional.observability };
  const backendFor = (): SiteImportBackend => optional.backend ?? composeSiteImportBackend({
    workspaceId: LOCAL_WORKSPACE, workspace, savedKeys: { restore: leaveSavedKeysOut },
    // The desktop starts the site only after receiving the result protocol.
    startSite: async () => ({ adminUrl: null, status: "stopped" }),
  }, { observability: optional.observability });
  if (request.tidy) {
    await inPlainWords({ stage: "tidy", run: () => backendFor().tidy({}), errors });
    return null;
  }
  const signal = optional.signal ?? terminationSignal({ stop });
  const print = optional.writeStdout ?? ((line: string) => process.stdout.write(line));
  const { backend, staged } = await inPlainWords({ stage: "verify", errors, run: async () => {
    const backend = backendFor();
    if (request.importId) return { backend, staged: backend.get({ principalId: LOCAL_PRINCIPAL, importId: request.importId }) as CopyImportView };
    const source = await resolveSource({ request, backend });
    const staged: CopyImportView = await backend.importBackup({ principalId: LOCAL_PRINCIPAL, source }, { signal });
    return { backend, staged };
  } }, { signal });
  if (reportMatches(staged, request, print)) return null;
  const done = await inPlainWords({ stage: "restore", errors, run: () => backend.completeOwner({
    principalId: LOCAL_PRINCIPAL, importId: staged.importId,
    adminPassword: (optional.mintOwnerPassword ?? mintOwnerPassword)(),
  }, { signal }) }, { signal });
  const result = localResult({ view: done, home: workspace.home({}) });
  print(`${JSON.stringify(result)}\n`);
  return result;
}

/** Owner setup can reuse the private stage. Updates require the selected site's own session. */
function reportMatches(staged: CopyImportView, request: ImportLocalRequest, print: (text: string) => void) {
  if (!staged.matches?.length || request.choice === "new") return false;
  const result = { status: "choose", importId: staged.importId, matches: staged.matches, choices: staged.choices };
  print(`${JSON.stringify(result)}\n`);
  return true;
}

/**
 * Aborts on SIGTERM. The backend's own failure path then discards the stage and the half-made site.
 * Without this handler SIGTERM would end the process mid-write and leave that partial site on disk.
 * The desktop stops this process through stdin instead, see {@link readRequestLine}.
 */
function terminationSignal({ stop }: { stop: AbortController }): AbortSignal {
  process.once("SIGTERM", () => stop.abort(new ValidationError({ message: STOPPED })));
  return stop.signal;
}

/**
 * The request line on stdin with this command's cap and wording; reading and the stop-on-close watch
 * are `readStdinRequestLine` in `@jini-ai/cli`.
 * @throws {ValidationError} when the request is over {@link MAX_REQUEST_BYTES}.
 */
export function readRequestLine({ input, stop }: { input: RequestLineStream; stop: AbortController }, _optional: Record<string, never> = {}): Promise<string> {
  return readStdinRequestLine({ input, stop }, {
    maxBytes: MAX_REQUEST_BYTES,
    tooLarge: () => new ValidationError({ message: "import-local: the request on stdin is too large." }),
    stopped: () => new ValidationError({ message: STOPPED }),
  });
}

/**
 * The new owner's password. An archive carries no accounts, and the importer rightly refuses the
 * shipped default, so the site gets a strong password nobody knows. Nobody needs it on this host:
 * the desktop signs in with its one-time boot token, and `tovu reset-owner` sets a known one for
 * anyone who later serves the site elsewhere. It replaces nothing, and is never printed or stored.
 */
function mintOwnerPassword(): string {
  return randomBytes(32).toString("base64url");
}

function parseRequest({ text }: { text: string }, _optional = {}): ImportLocalRequest {
  const raw: ImportLocalRequest & { [key: string]: unknown } = parseRequestObject({ text }, {
    invalid: () => new ValidationError({ message: "import-local: stdin must contain one JSON request object." }),
  });
  if (raw.tidy === true && Object.keys(raw).length === 1) return { tidy: true };
  if (raw.importId !== undefined) return resumeNewSite(raw);
  if (Object.keys(raw).some(key => !["file", "url", "choice"].includes(key)) || (raw.file === undefined) === (raw.url === undefined)) {
    throw new ValidationError({ message: "import-local: provide exactly one of file or url." });
  }
  return checkedSource(raw);
}

function resumeNewSite(raw: ImportLocalRequest) {
  if (Object.keys(raw).length !== 2 || raw.choice !== "new" || typeof raw.importId !== "string" || !raw.importId) {
    throw new ValidationError({ message: "Choose a new site or open the matching website to review updates." });
  }
  return raw;
}

function checkedSource(raw: ImportLocalRequest) {
  if (raw.choice !== undefined && raw.choice !== "new") throw new ValidationError({ message: "Choose a new site here, or open the matching website to review updates." });
  if (raw.file !== undefined && (typeof raw.file !== "string" || !path.isAbsolute(raw.file))) throw new ValidationError({ message: "import-local: file must be an absolute path." });
  return raw;
}

async function resolveSource({ request, backend }: { request: ImportLocalRequest; backend: SiteImportBackend }): Promise<SiteImportSource> {
  if (request.file === undefined) return { url: request.url! };
  const archive = await readBoundedArchive({ file: request.file });
  return { uploadId: (await backend.upload({ principalId: LOCAL_PRINCIPAL, archive })).uploadId };
}

/** Reads exactly the size it checked, so a file that grows after the check still cannot pass the cap. */
async function readBoundedArchive({ file }: { file: string }): Promise<Buffer> {
  let handle: fsp.FileHandle;
  try { handle = await fsp.open(file, "r"); }
  catch (error) { throw new ValidationError({ message: (error as NodeJS.ErrnoException).code === "ENOENT" ? "That file is missing. Choose the .tovu.zip again. No website was created." : "That file could not be read. Choose a readable .tovu.zip and try again. No website was created." }, { cause: error }); }
  try {
    const { size } = await handle.stat();
    if (size > SHARE_LIMITS.maxArchiveBytes) throw new ValidationError({ message: "That file is over the 300 MiB import limit. No website was created." });
    const archive = Buffer.allocUnsafe(size);
    const { bytesRead } = await handle.read(archive, 0, size, 0);
    return archive.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

const IMPORT_STAGE_FAILURE = {
  verify: "The archive could not be staged. No site was created.",
  restore: "The import outcome could not be confirmed. Check Sites before trying again.",
  tidy: "Old import files could not be cleared.",
};

function importRefusal({ error }: { error: unknown }, _optional = {}): ValidationError | undefined {
  if (error instanceof ValidationError) return error;
  if (error instanceof SiteShareRefusal || error instanceof ImportHistoryUnavailable) return new ValidationError({ message: error.message });
  if (error instanceof FileLockTimeoutError) return new ValidationError({ message: IMPORT_BUSY });
  // The ZIP reader provides no typed error for a missing central directory.
  if (error instanceof Error && /end of central directory|not a zip file/i.test(error.message)) return new ValidationError({ message: NOT_A_ZIP });
  return undefined;
}

async function inPlainWords<T>(
  { run, stage, errors }: {
    run: () => T | Promise<T>; stage: keyof typeof IMPORT_STAGE_FAILURE;
    errors: { reporter: Pick<ErrorReporter, "record">; observability?: ObservabilityPort };
  },
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  const { reporter, observability } = errors;
  const operation = `site.import.${stage}`;
  const tracker = startOperation({ name: operation, observability });
  try {
    const result = await tracker.run(run);
    endOnce({ tracker, verdict: { outcome: "completed", failed: false } });
    return result;
  } catch (error) {
    const refusal = signal?.aborted && Object.is(error, signal.reason)
      ? new ValidationError({ message: STOPPED })
      : importRefusal({ error });
    if (refusal) {
      endOnce({ tracker, verdict: { outcome: "refused", failed: false } });
      throw refusal;
    }
    const { errorId } = reporter.record({ error, operation, tracker, step: operation });
    endOnce({ tracker, verdict: { outcome: "failed", failed: true } });
    throw new ValidationError({ message: `${IMPORT_STAGE_FAILURE[stage]} Contact support with error ID ${errorId}.` });
  }
}

function localResult({ view, home }: { view: SiteImportView; home: string }): ImportLocalResult {
  const credentials = view.credentialWarnings.length;
  return {
    dir: path.join(home, view.newSiteName!),
    name: view.newSiteName!,
    siteId: view.newSiteId!,
    warnings: [...(view.warnings ?? []), ...(credentials ? [`${credentials} imported ${credentials === 1 ? "item looks" : "items look"} like saved credentials. Check them before publishing.`] : [])],
  };
}
