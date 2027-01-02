import { checkForUpdateFromFeed, type SiteUpdatePlan, type MigrationReadiness } from "@jini-ai/devops/deploy";
import { ToolInputError } from "@jini-ai/core";
import type { SiteUpdateCheckRuntime, SiteUpdateLockPort } from "./tools.js";
import type { HostedPlan, HostedProvider } from "./hosted-supervisor.js";
import { hostedSupervisor } from "./hosted-supervisor.js";
import { handOffApproved } from "./approved-handoff.js";

export const manualSteps = "Make a recovery point in Database, deploy the release from your hosting dashboard, then check /readyz and the running version. If migrations ran, review Recovery before reverting.";

export interface HostedInputs {
  root: string;
  reportError?(error: unknown): void;
  provider: HostedProvider;
  check: SiteUpdateCheckRuntime;
  lock: SiteUpdateLockPort;
  plan(from: string, to: string, notes: string): Promise<HostedPlan>;
  capture(owner: string): Promise<{ backupId: string; artifactRef: string }>;
  rehearse(plan: HostedPlan, artifact: string): Promise<MigrationReadiness>;
}

/** Only the owner-confirmed tool invokes this preparation. The serving process consumes the durable queue. */
export function hostedRuntime(input: HostedInputs) {
  const { check, provider, lock } = input;
  const supervisor = hostedSupervisor(input.root, provider, Date.now, input.reportError);
  const site = {
    checkForUpdate: ({ runningVersion }: { runningVersion: string }, options = {}) =>
      checkForUpdateFromFeed({ runningVersion, feed: check.feed }, { ...options, ids: check.ids }),
    planUpdate: ({ runningVersion, update }: { runningVersion: string; update: { latest: string; notes: string } }) =>
      input.plan(runningVersion, update.latest, update.notes),
  };
  async function approved(plan: SiteUpdatePlan, owner: string, signal?: AbortSignal) {
    const fresh = await input.plan(plan.fromVersion, plan.toVersion, plan.notes);
    if (JSON.stringify(fresh) !== JSON.stringify(plan)) throw new ToolInputError({ message: "The release changed. Review a new plan." });
    const job = supervisor.begin(fresh);
    let artifact = "";
    let reason = "Preparation stopped. No deployment started.";
    try {
      const result = await handOffApproved({ plan, approvedBy: owner, handoff: supervisor.handoff(job.id), ports: {
        ids: check.ids,
        backup: { createBackup: async () => {
          const copy = await input.capture(owner);
          artifact = copy.artifactRef;
          return { backupId: copy.backupId };
        } },
        readiness: { check: () => input.rehearse(fresh, artifact) },
      } }, { signal });
      reason = result.message;
      if (result.outcome === "updating") return { ...result, message: "Deployment queued. Check status after restart. Restoring data requires separate approval." };
      return result;
    } finally { supervisor.stop(job, reason); }
  }
  return { ...check, site, lock, approved, tick: supervisor.tick, readLastAttempt: supervisor.readLastAttempt,
    async details(from?: string, to?: string) {
      const job = supervisor.read();
      const attempt = job && { phase: job.phase, backupId: job.backupId, operationId: job.id };
      if (!from || !to) return { attempt };
      try {
        const plan = await input.plan(from, to, "");
        return { attempt, plan, tool: "site_update_apply" };
      } catch (error) {
        input.reportError?.(error);
        return { attempt, steps: manualSteps };
      }
    },
  };
}
