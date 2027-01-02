/**
 * @file Tovu's binding of `@jini-ai/admin`'s page-wide failure reporter: Tovu's failure vocabulary,
 * secret redaction, version labels and server codes. Jini owns the disclosure rules; this module
 * calls the factory once and the app imports the bound values.
 */
import { describeRequestFailure, formatUserFacingError } from "@jini-ai/core";
import { createFailureChannel } from "@jini-ai/ui/panel-kit";
import { decodeApiError } from "@jini-ai/protocol";
import { createAdminFailureReporter } from "@jini-ai/admin/shell/lib/admin-failure-reporter";
import { ADMIN_FAILURE_VOCABULARY } from "@tovu/contracts/admin-failure-copy";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { TOVU_ADMIN_ERROR_OPTIONS } from "./admin-error-options";

/** The server's codes for "the assistant's background service is not running right now". Boot
 * registers the agent daemon without spawning it, and an idle daemon parks; passive reads must not
 * wake it (W4-E2), so they answer one of these until the dock activates it or a message is sent.
 * `AGENT_DAEMON_KNOWN_FAILED` (a boot that really failed) is deliberately absent: that stays loud. */
const ASSISTANT_NOT_RUNNING_CODES: ReadonlySet<string> = new Set(["AGENT_DAEMON_PARKED", "AGENT_DAEMON_UNAVAILABLE"]);

/** One retained incident for this admin instance; reset invalidates older in-flight requests. */
export const { adminFailureChannel, isPageWideFailure, publishAdminFailure, publishLocalAdminFailure } = createAdminFailureReporter({
  channel: createFailureChannel({}, {}),
  vocabulary: ADMIN_FAILURE_VOCABULARY,
  redaction: TOVU_ERROR_REDACTION_OPTIONS,
  appVersion: TOVU_ADMIN_ERROR_OPTIONS.appVersion,
  jiniVersion: TOVU_ADMIN_ERROR_OPTIONS.jiniVersion,
  decodeError: decodeApiError,
  notRunningCodes: ASSISTANT_NOT_RUNNING_CODES,
  formatUserFacingError,
  describeRequestFailure,
});

type ReadFailure = { startupId?: string | undefined; path: string; failure: NonNullable<ReturnType<typeof adminFailureChannel.getSnapshot>> };
let readFailure: ReadFailure | undefined;
let dockIncident: string | undefined;

/** A matching poll can finish on either side of the dock opening. Keep unrelated notices intact. */
export function claimStartupNotice(id: string) {
  dockIncident = id;
  if (readFailure?.startupId === id && readFailure.failure === adminFailureChannel.getSnapshot()) {
    readFailure = undefined;
    adminFailureChannel.reset();
  }
  return () => { if (dockIncident === id) dockIncident = undefined; };
}

function alreadyShown(startupId: string | undefined, shown: ReturnType<typeof adminFailureChannel.getSnapshot>): boolean {
  if (!startupId) return false;
  if (startupId === dockIncident) return true;
  // Compare server IDs before display redaction. A reset or another notice ends this match.
  return readFailure?.startupId === startupId && readFailure.failure === shown;
}

/** Run a page-wide report for a GET, remembering which request it was about. */
export function reportReadFailure({ path, report }: { path: string; report: () => void }, { startupId }: { startupId?: string | undefined } = {}): void {
  const before = adminFailureChannel.getSnapshot();
  if (alreadyShown(startupId, before)) return;
  report();
  const failure = adminFailureChannel.getSnapshot();
  if (failure && failure !== before) readFailure = { path, failure, startupId };
}

/** A screen that shows its own load failure takes that request's report off the page-wide notice. */
export function takeReadFailure({ pathPart }: { pathPart: string }, _optional: Record<string, never> = {}): ReadFailure["failure"] | null {
  const current = readFailure;
  if (!current || !current.path.includes(pathPart) || adminFailureChannel.getSnapshot() !== current.failure) return null;
  readFailure = undefined;
  adminFailureChannel.reset();
  return current.failure;
}
