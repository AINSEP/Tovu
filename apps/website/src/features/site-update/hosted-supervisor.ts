import { randomUUID } from "node:crypto";
import { ToolInputError } from "@jini-ai/core";
import type { SiteUpdatePlan } from "@jini-ai/devops/deploy";
import { maintenanceState } from "../maintenance/state.js";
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

export function hostedSupervisor(root: string, provider: HostedProvider, now = Date.now) {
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
    const accepted = await provider.deploy(rollback ? old.plan.previous : old.plan.revision).catch(() => undefined);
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
    if (job.phase !== "checking" && job.phase !== "reverting") return;
    const back = job.phase === "reverting";
    if (await provider.healthy(back ? job.plan.previous : job.plan.revision).catch(() => false)) {
      move(job, back ? "rolled-back" : "updated", back ? "The update failed. The previous build is healthy again." : "The new build passed its health check.");
    } else if (now() >= job.deadline) await failHealth(job, back);
  }
  async function failHealth(job: Attempt, back: boolean) {
    if (back) move(job, "inspect", manual);
    else if (job.plan.migrations.length) move(job, "restore-required", restore);
    else await dispatch(job, true);
  }
  const handoff: ApprovedHandoffPorts = {
    async submitPrepared({ prepared }) {
      const job = state.read();
      if (job?.backupId === prepared.backupId) return { operationId: job.id };
      if (job?.phase !== "backup" || JSON.stringify(job.plan) !== JSON.stringify(prepared.plan)) throw busy();
      move(job, "queued", "Backup complete. Waiting for deployment.", prepared.backupId);
      return { operationId: job.id };
    },
    async readLastAttempt() {
      const job = state.read();
      if (!job) return undefined;
      const status = job.phase === "updated" || job.phase === "rolled-back" ? job.phase
        : ["failed", "inspect", "restore-required"].includes(job.phase) ? "failed" : "updating";
      return { status, toVersion: job.plan.toVersion, summary: job.summary };
    },
  };
  return { tick, handoff, read: state.read, begin,
    stop(job: Attempt, summary: string) {
      if (state.read()?.phase === "backup") move(job, "failed", summary);
    },
  };
}
