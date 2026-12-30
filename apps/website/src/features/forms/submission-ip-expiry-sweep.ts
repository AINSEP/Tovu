import { createSubmissionIpRetentionRepo } from "#src/features/forms/submission-ip-retention";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createJsonConsoleLogger } from "@jini-ai/core/primitives";
import { sweepExpiredSubmissionIps } from "@jini-ai/cms/forms";
import {
  startSubmissionIpExpirySweep as startSweepRunner,
  SUBMISSION_IP_SWEEP_INTERVAL_MS,
  type SubmissionIpSweep,
} from "@jini-ai/cms/forms/site/submission-ip-expiry-sweep";
import type { ContentKernel } from "../../platform/db/content-kernel.js";
const consoleLogger = createJsonConsoleLogger({ event: "forms.submission.ip.expiry" });

function reportPurgeFailure({ reporter }: { reporter?: Pick<ErrorReporter, "record"> }, _optional = {}): void {
  const operation = "forms.submission-ip-expiry";
  const step = "Purge expired form submission IP addresses";
  // Database errors here can contain the very addresses the retention policy is meant to erase.
  if (reporter) reporter.record({ operation, step, error: new Error("Expired form submission IP addresses could not be purged.") });
  else consoleLogger.warn({ message: "[submission-ip-expiry-sweep] purge failed" });
}

/**
 * Host binding of `@jini-ai/cms/forms/site/submission-ip-expiry-sweep`: binds this site's kernel
 * repo and private failure report. The pinned package release supplies the default sweep.
 */
export function startSubmissionIpExpirySweep(
  { kernel, sweep: suppliedSweep }: { kernel: ContentKernel; sweep?: SubmissionIpSweep },
  options: { intervalMs?: number; now?: () => number; reporter?: Pick<ErrorReporter, "record">; onError?: (required: { error: unknown }) => void } = {},
): () => Promise<void> {
  const { intervalMs = SUBMISSION_IP_SWEEP_INTERVAL_MS, now = Date.now, reporter, onError = () => reportPurgeFailure({ reporter }) } = options;
  return startSweepRunner({ repo: createSubmissionIpRetentionRepo({ kernel }), sweep: suppliedSweep ?? sweepExpiredSubmissionIps, onError }, { intervalMs, now });
}
