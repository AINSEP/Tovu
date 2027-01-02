import { randomUUID } from "node:crypto";
import { ToolInputError } from "@jini-ai/core";
import type { SiteUpdatePlan } from "@jini-ai/devops/deploy";
import { maintenanceState } from "#src/platform/db/sqlite/maintenance-state";
import type { ApprovedHandoffPorts } from "./approved-handoff.js";

export interface HostedPlan extends SiteUpdatePlan {
  previous: string;
  revision: string;
  migrations: string[];
  notesUrl: string;
  restart: string;
  destination: string;
}

export interface HostedProvider {
  restored?(backupId: string): Promise<boolean>;
  deploy(revision: string): Promise<boolean>;
  healthy(revision: string): Promise<boolean>;
  destination: string;
}

type Phase = "backup" | "queued" | "checking" | "reverting" | "updated" | "rolled-back" | "failed" | "restore-required" | "inspect";
interface Attempt {
  id: string;
  phase: Phase;
  deadline: number;
  plan: HostedPlan;
  backupId?: string;
  summary: string;
}
const timeout = 15 * 60_000;
const finished = new Set<Phase>(["updated", "rolled-back", "failed"]);
const busy = () => new ToolInputError({ message: "An update is already running or needs recovery. Check its status first." });
const manual = "The deployment could not be verified. Check the host before trying again.";
const restore = "The new build did not pass its health check. Data may have changed. Approve a separate restore in Recovery before reverting. Restoring discards newer changes.";

function attemptStatus(phase: Phase) {
  if (phase === "updated" || phase === "rolled-back") return phase;
  return ["failed", "inspect", "restore-required"].includes(phase) ? "failed" : "updating";
}

/** A restarting host refuses connections for a while. The caller reports the last refusal once, at the deadline. */
async function probe(provider: HostedProvider, revision: string): Promise<{ healthy: boolean; refusal?: { error: unknown } }> {
  try { return { healthy: await provider.healthy(revision) }; }
  catch (error) { return { healthy: false, refusal: { error } }; }
}

export function hostedSupervisor(root: string, provider: HostedProvider, now = Date.now, reportError?: (error: unknown) => void) {
  const state = maintenanceState<Attempt>(root, "update");
  function begin(plan: HostedPlan) {
    return state.change(old => {
      if (old && !finished.has(old.phase)) throw busy();
      return { id: randomUUID(), phase: "backup", deadline: now() + timeout, plan, summary: "Making a recovery point." };
    });
  }
  // A competing tick, or a late answer from the old process, cannot dispatch a second replacement.
  function move(old: Attempt, phase: Phase, summary: string, backupId = old.backupId) {
    return state.change(current => {
      if (old.id !== current?.id || old.phase !== current.phase) throw busy();
      return { ...old, phase, summary, deadline: now() + timeout, backupId };
    });
  }
  async function dispatch(old: Attempt, rollback: boolean) {
    const next = rollback
      ? move(old, "reverting", "Checking the previous build after the update failed.")
      : move(old, "checking", "Waiting for the new build to answer its health check.");
    // Commit the intent before the network call. A lost response may still mean the host accepted it.
    const accepted = await provider.deploy(rollback ? old.plan.previous : old.plan.revision).catch((error: unknown) => void reportError?.(error));
    if (accepted === false) move(next, rollback ? "inspect" : "failed", rollback ? manual : "The host refused the deployment. No replacement started.");
  }
  async function tick() {
    const job = state.read();
    if (!job || finished.has(job.phase)) return;
    if (job.plan.destination !== provider.destination) return;
    if (job.phase === "backup") {
      if (now() >= job.deadline) move(job, "failed", "Backup preparation was interrupted. No deployment started.");
      return;
    }
    if (job.phase === "queued") return dispatch(job, false);
    if (job.phase === "checking" || job.phase === "reverting") return verify(job);
    return observeRecovery(job);
  }
  // Only observe manual recovery. A receipt alone cannot prove which schema a later boot opened.
  async function observeRecovery(job: Attempt) {
    if (await provider.healthy(job.plan.revision)) {
      move(job, "updated", "The new build recovered and passed its health check.");
      return;
    }
    if (job.phase === "restore-required" && (!job.backupId || !await provider.restored?.(job.backupId))) return;
    if (await provider.healthy(job.plan.previous)) move(job, "rolled-back", "Recovery complete. The previous build is healthy again.");
  }
  async function verify(job: Attempt) {
    const back = job.phase === "reverting";
    const { healthy, refusal } = await probe(provider, back ? job.plan.previous : job.plan.revision);
    if (healthy) {
      move(job, back ? "rolled-back" : "updated", back ? "The update failed. The previous build is healthy again." : "The new build passed its health check.");
    } else if (now() >= job.deadline) {
      if (refusal) reportError?.(refusal.error);
      await failHealth(job, back);
    }
  }
  async function failHealth(job: Attempt, back: boolean) {
    if (back) move(job, "inspect", manual);
    else if (job.plan.migrations.length) move(job, "restore-required", restore);
    else await dispatch(job, true);
  }
  const handoff = (operationId: string): ApprovedHandoffPorts => ({
    async submitPrepared({ prepared }) {
      const job = state.read();
      if (job?.id !== operationId) throw busy();
      if (job.backupId === prepared.backupId) return { operationId: job.id };
      if (job.phase !== "backup" || JSON.stringify(job.plan) !== JSON.stringify(prepared.plan)) throw busy();
      move(job, "queued", "Backup complete. Waiting for deployment.", prepared.backupId);
      return { operationId: job.id };
    },
    readLastAttempt,
  });
  const readLastAttempt: ApprovedHandoffPorts["readLastAttempt"] = async () => {
      const job = state.read();
      if (!job) return undefined;
      return { status: attemptStatus(job.phase), toVersion: job.plan.toVersion, summary: job.summary };
  };
  return { tick, handoff, readLastAttempt, read: state.read, begin,
    stop(job: Attempt, summary: string) {
      const current = state.read();
      if (current?.id === job.id && current.phase === "backup") move(job, "failed", summary);
    },
  };
}
