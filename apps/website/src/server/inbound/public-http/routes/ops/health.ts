import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { Express } from "express";
import { asyncRoute } from "@jini-ai/http-kit";
import { processBuildCommit, readBuildCommit } from "#src/server/runtime/composition/build-release";

import type { BootModuleResult, ModuleLifecycleStatus } from "@jini-ai/core/contracts/site/lifecycle-boot-lifecycle";
import { getReadinessSnapshot, isAssistantDaemonKnownFailed } from "#src/server/runtime/lifecycle/readiness-state";
import type { DatabaseProbe } from "./database-probe.js";

/** `/readyz` needs no `RouteDeps` (it reads the module-level readiness-state singleton and takes its
 * database probe) — a narrower type than `RouteRegistrar`, and the shape `modules/core.ts` composes directly (ADR-046
 * Phase 3). The two liveness probes (`/health`, `/healthz`) are Jini `@jini-ai/cms` route specs now,
 * mounted by `modules/core.ts`; `/readyz` stays hand-written here because `tovu deploy config`
 * (`features/deployments/deploy-config.ts`) derives the platform health-check path from the path literal in
 * this file's `registerReadyzRoute` `app.get` call. */
type NoDepsRouteRegistrar = (required: { app: Express }, optional?: { runningDaemon?: () => string | undefined; productRoot?: string; databaseReadable?: DatabaseProbe; freeDiskBytes?: () => Promise<number> }) => void;

/**
 * ADR-046 Phase 2 (SPEC-030 REQ-09) — 200 when every CRITICAL module in the current readiness
 * snapshot is `ready` and the database can be read, else 503 listing only critical failures' `name`/`reasonCode` (no
 * remediation hints, no owner — a lower-trust operational endpoint; the full detail lives behind
 * `system.read` admin auth, see `apps/website/src/server/inbound/admin-http/routes/system/module-status.ts`).
 *
 * `assistantDaemonKnownFailed` (degraded-boot defect fix) is the one deliberate, narrow exception
 * to "no optional-module detail here": a plain boolean, present only when true, naming no reason,
 * owner, or remediation hint — so it does not weaken the "no leaked detail" guarantee this route's
 * own tests already pin for optional modules generally. It exists because e2e suites (see
 * `development/e2e/daemon-ready.ts`) need to tell "the agent daemon we just spawned is known to
 * have crashed" apart from "nothing has answered yet" WITHOUT holding an admin session — a bare TCP
 * connect to the daemon's own port cannot make that distinction, since a leaked port can still be
 * squatted by an unrelated, healthy-looking orphaned process from a previous run.
 */
export const registerReadyzRoute: NoDepsRouteRegistrar = ({ app }, { productRoot, databaseReadable, freeDiskBytes, runningDaemon } = {}) => {
  // Read the packaged commit at registration so both readiness outcomes identify the same build.
  // Use the same process identity that startup records and Deployment History displays.
  const buildCommit = productRoot === undefined ? processBuildCommit({}) : readBuildCommit({ productRoot });
  const unresponsive = daemonLiveness();
  app.get("/readyz", asyncRoute({ handler: async (_req, res) => {
    if (unresponsive(runningDaemon?.())) res.set("X-Assistant-Daemon", "unresponsive");
    if (buildCommit) res.set("X-Build-Commit", buildCommit);
    if (freeDiskBytes) await reportDiskSpace(res, freeDiskBytes);
    const snapshot = getReadinessSnapshot();
    const daemonField = isAssistantDaemonKnownFailed() ? { assistantDaemonKnownFailed: true as const } : {};

    // Boot state is a record of startup only; the database can fail long after it.
    if (snapshot.ok && databaseReadable && !await databaseReadable()) {
      res.status(503).json({ ready: false, failures: [{ name: "database", reasonCode: "database_unreadable" }], ...daemonField });
      return;
    }
    if (snapshot.ok) {
      res.json({ ready: true, ...daemonField });
      return;
    }
    // The type predicate (rather than a plain boolean filter) narrows `m.lifecycle` for the `.map`
    // below: the filter already guarantees `status !== "ready"`, so a `.lifecycle.status === "ready"
    // ? null : ...` fallback in the map would be unreachable dead code — this makes that guarantee
    // visible to the type checker instead of re-deriving it at runtime.
    const failures = snapshot.modules
      .filter(
        (m): m is BootModuleResult & { lifecycle: Exclude<ModuleLifecycleStatus, { status: "ready" }> } =>
          m.criticality === "critical" && m.lifecycle.status !== "ready"
      )
      .map((m) => ({ name: m.name, reasonCode: m.lifecycle.reasonCode }));
    res.status(503).json({ ready: false, failures, ...daemonField });
  } }));
};

/** Sample only on demand, reporting the last completed probe without delaying readiness.
 * Any HTTP response (including an authentication refusal) proves the event loop is alive.
 * No credentials, redirects, or requests to wake a parked process. */
function daemonLiveness() {
  let sample: { origin: string; retryAt: number; failed: boolean } | undefined;
  return (origin: string | undefined): boolean => {
    if (!origin) {
      sample = undefined;
      return false;
    }
    if (sample?.origin !== origin) sample = { origin, retryAt: 0, failed: false };
    const current = sample;
    if (Date.now() >= current.retryAt) {
      current.retryAt = Date.now() + 5_000;
      void fetch(origin, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(200) }).then(
        () => { current.failed = false; },
        () => { current.failed = true; },
      );
    }
    return current.failed;
  };
}

async function reportDiskSpace(res: import("express").Response, freeDiskBytes: () => Promise<number>) {
  // Hosting probes depend on the existing JSON. Disk pressure is advisory even at zero bytes.
  try { res.set("X-Disk-Free-Bytes", String(await freeDiskBytes())); }
  catch (error) {
    /* A missing measurement says nothing about database readability. */
    console.debug("Could not read available disk space", describeErrorForLog({ err: error }));
  }
}
