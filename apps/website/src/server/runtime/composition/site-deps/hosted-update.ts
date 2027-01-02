import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import type { HttpClientPort } from "@jini-ai/core/primitives";
import { runDeploy } from "@jini-ai/devops/deploy";
import { bindDeployOpsRuntime } from "#src/features/deployments/deploy-ops/run-ops";
import { hostedRuntime, manualSteps, type HostedInputs } from "#src/features/site-update/hosted-runtime";
import { createSnapshotCopyRehearsal } from "#src/features/site-update/candidate-readiness";
import type { SiteUpdateCheckRuntime, SiteUpdateLockPort } from "#src/features/site-update/tools";
import type { RouteDeps } from "#src/server/routes/types";
import { resolveProductRoot } from "#src/platform/site-dir/index";
import { processBuildCommit, readBuildCommit } from "../build-release.js";
import { createHttpJsonGetter } from "./site-update-binding.js";
import { openNativeSqlite, sqliteKernel } from "#src/platform/db/kernel/drivers/sqlite";
import { openSqliteContentConnection } from "#src/platform/db/sqlite/content-db";

type Get = ReturnType<typeof createHttpJsonGetter>;
const sha = /^[a-f0-9]{40}$/;

async function release(get: Get, feed: string, to: string) {
  const latest = await get({ url: feed }) as { tag_name: string; html_url: string; draft: boolean; prerelease: boolean };
  if (latest.draft || latest.prerelease || ![to, "v" + to].includes(latest.tag_name)) throw new Error("Release changed");
  const url = new URL(latest.html_url);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid release URL");
  const base = feed.replace(/\/releases\/latest$/, "");
  const commit = await get({ url: base + "/commits/" + encodeURIComponent(latest.tag_name) }) as { sha: string };
  if (!sha.test(commit.sha)) throw new Error("Release build unknown");
  return { revision: commit.sha, notesUrl: url.href, base };
}

export async function changedMigrations(get: Get, base: string, previous: string, revision: string) {
  const diff = await get({ url: base + "/compare/" + previous + "..." + revision }) as {
    merge_base_commit: { sha: string }; files: Array<{ filename: string; previous_filename?: string }>;
  };
  // The provider caps comparisons at 300 paths. An incomplete diff cannot establish rollback safety.
  if (diff.merge_base_commit.sha !== previous || !Array.isArray(diff.files) || diff.files.length >= 300) throw new Error("Incomplete comparison");
  return diff.files.flatMap(file => [file.filename, file.previous_filename ?? ""])
    .filter(name => /^apps\/website\/src\/platform\/db\/(migrations|drizzle[^/]*)\//.test(name));
}

async function copySnapshot({ artifactRef }: { artifactRef: string }) {
  const dir = await mkdtemp(join(tmpdir(), "site-update-"));
  const databasePath = join(dir, "content.db");
  const dispose = () => rm(dir, { recursive: true, force: true });
  try {
    await copyFile(artifactRef, databasePath);
    return { databasePath, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// Only an operator-staged server build can supply executable migrations. Never load code from the feed.
const rehearse: HostedInputs["rehearse"] = async (plan, artifactRef) => {
  const root = process.env.TOVU_UPDATE_CANDIDATE_ROOT;
  const check = createSnapshotCopyRehearsal({
    copySnapshot,
    stagedCandidate: async ({ version }) => {
      if (!plan.migrations.length) return { version, release: "" };
      if (!root || readBuildCommit({ productRoot: root }, { env: {} }) !== plan.revision) return null;
      return { version, release: root };
    },
    runCandidateMigrations: async ({ databasePath, candidate }) => {
      if (candidate.release) await migrateCopy(candidate.release, databasePath);
      const db = openNativeSqlite(databasePath, { readonly: true });
      try {
        return db.pragma("integrity_check", { simple: true }) === "ok" ? { status: "ok" } : { status: "blocked", reason: "The database copy failed verification." };
      } finally { db.close(); }
    },
  });
  return check({ artifactRef, fromVersion: plan.fromVersion, toVersion: plan.toVersion });
};

async function migrateCopy(root: string, filePath: string) {
  const runner = await import(pathToFileURL(join(root, "apps/website/src/platform/db/migrations/index.js")).href) as typeof import("#src/platform/db/migrations/index");
  const db = openSqliteContentConnection({ filePath });
  try { await runner.migrateContentDatabase({ kernel: sqliteKernel<unknown>({ source: db }) }); }
  finally { db.$client.close(); }
}

async function capture(deps: RouteDeps, owner: string) {
  const { restorePoint } = await deps.dbOps.getCapabilities();
  if (restorePoint.kind !== "file-snapshot" || restorePoint.costClass !== "cheap") throw new Error("Automatic snapshot unavailable");
  const backupId = randomUUID();
  const point = await deps.dbOps.captureRestorePoint({ scopeId: "site-update" });
  await deps.restorePointsRepo.save({
    restorePointId: backupId, idempotencyKey: backupId, createdBy: owner, createdAt: new Date().toISOString(),
    trigger: "manual", costClass: "cheap", kind: "file-snapshot", ...point,
  });
  return { backupId, artifactRef: point.artifactRef };
}

async function healthy(client: HttpClientPort, origin: string, revision: string) {
  const response = await client.send({ request: { method: "GET", url: new URL("/readyz", origin).href, headers: { "cache-control": "no-cache" }, idleTimeoutMs: 10000, signal: AbortSignal.timeout(15000) } });
  return response.status === 200 && response.headers["x-build-commit"] === revision && JSON.parse(response.bodyText).ready === true;
}

/** A host takes part once its own plugin overlay says that its deploy accepts a commit. Others get the manual steps. */
export function deploysCommits(platform: string, { productRoot = resolveProductRoot({}) }: { productRoot?: string } = {}): boolean {
  if (!/^[a-z0-9-]+$/.test(platform)) return false;
  const file = join(productRoot, "content/agent-plugin-overlays", platform, "hosted-update.json");
  return existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as { deploysCommits?: unknown }).deploysCommits === true;
}

export function bindHostedUpdate(check: SiteUpdateCheckRuntime, deps: RouteDeps, client: HttpClientPort, lock: SiteUpdateLockPort) {
  const { TOVU_UPDATE_PLATFORM: platform, TOVU_UPDATE_TARGET: target, TOVU_UPDATE_ORIGIN: origin,
    TOVU_UPDATE_FEED_URL: feed, TOVU_UPDATE_CREDENTIAL_LABEL: credentialLabel } = process.env;
  const previous = processBuildCommit({});
  if (!platform || !deploysCommits(platform) || !target || !origin?.startsWith("https://") || !feed || !previous || !sha.test(previous)) {
    return { ...check, details: async () => ({ steps: manualSteps }) };
  }
  const destination = platform + "/" + target;
  const get = createHttpJsonGetter({ client });
  return hostedRuntime({
    check, root: join(deps.siteBinding.dir, ".maintenance"), lock, rehearse,
    reportError: error => processIncidentReporter.record({ error, operation: "site.update.plan", step: "Read hosted update plan" }),
    capture: owner => capture(deps, owner),
    provider: {
      async restored(backupId) {
        const latest = await deps.databaseLedgerRepo.query({ kind: "restore.executed", outcome: "success", limit: 1 });
        return latest.items[0]?.restorePointId === backupId;
      },
      destination, healthy: revision => healthy(client, origin, revision),
      deploy: async ref => (await runDeploy({ deps: bindDeployOpsRuntime(deps), input: { platform, target, credentialLabel, ref } }, { signal: AbortSignal.timeout(60000) })).started,
    },
    async plan(fromVersion, toVersion, notes) {
      const installed = await deps.loadDeployOps({ workspaceId: deps.workspaceId });
      if (!installed.get(platform)?.module.deploy) throw new Error("Host cannot deploy");
      const { revision, notesUrl, base } = await release(get, feed, toVersion);
      const migrations = await changedMigrations(get, base, previous, revision);
      return { previous, revision, migrations, fromVersion, toVersion, notes, notesUrl, destination, restart: "The hosted website and its background workers will restart." };
    },
  });
}
