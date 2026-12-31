import type { SiteCopyUpdatePorts } from "@jini-ai/devops/backup/site/import-backend";
import { recordImportedCopy } from "./site-copy-snapshot.js";
import { forkMatchingImport, matchingSites, type CopyImportView } from "#src/features/site-backup/site-copy";
import { endOnce, startOperation, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { SiteImportRecord } from "@jini-ai/core/contracts/site/site-import-history";
import fs from "node:fs";
import type { ImportHistoryPolicy } from "@jini-ai/core/contracts/site/site-import-history";
import type { SqliteSyncClient } from "@jini-ai/core/contracts/storage";
import { createImportIndexIntegrityMemo, openImportIndex } from "@jini-ai/devops/backup/site/import-index/open";
import { ImportHistoryUnavailable } from "@jini-ai/devops/backup/site/import-index/errors";
import { openNativeSqlite, sqliteQuickCheckPasses } from "#src/platform/db/kernel/drivers/sqlite";
import { bindSiteImportBackfill } from "./site-import-backfill.js";
import { bindSiteImportIndexState } from "./site-import-index-state.js";
import { createDurableJsonFile, createNodeDurableJsonPorts, withFileLock } from "@jini-ai/platform/fs";
import { createSiteImportPayloadFs } from "#src/server/runtime/composition/site-import-payload-fs";
import { join } from "node:path";
import * as yauzl from "yauzl";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createSiteImportBackend } from "#src/features/site-backup/import-backend";
import { type SiteImportBackend } from "@jini-ai/devops/backup/site/import-backend";
import { createShareArchiveReader } from "#src/features/site-backup/import-archive-reader";
import { SiteImportRegistry } from "@jini-ai/devops/backup/site/import-registry";
import type { SiteSavedKeysPort } from "@jini-ai/devops/backup/site/saved-keys-port";
import { createDefaultHttpClient } from "#src/platform/http/client";
import { SITE_IMPORT_EGRESS_POLICY } from "#src/platform/http/egress-policies";
import type { SitesWorkspace } from "#src/platform/site-dir/index";
import { runtimeSchemaVersion } from "#src/platform/site-dir/schema-guard";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { createSite } from "./site-dir.js";
import { rebuildImportDatabase, restoreStagedImport } from "./site-portability.js";
import { THEME_PLACEMENT_CHECKS } from "./theme-placement-checks.js";

/**
 * The one wiring of the site importer: the same verifier, sanitizer, guarded download and restore
 * whichever host runs it. A running site serves it over its admin routes (`deps.ts`); `tovu
 * import-local` runs it in a one-shot process for the desktop app, which has no site to ask.
 * Import payloads live in app-data, outside every served/source tree, including app-data DBs.
 * @complexity O(1) composition, no I/O beyond the registry's own directory setup.
 */
export function composeSiteImportBackend(
  required: {
    workspaceId: string;
    workspace: SitesWorkspace;
    savedKeys: Pick<SiteSavedKeysPort, "restore">;
    startSite: (required: { name: string }) => Promise<{ adminUrl: string | null; status: string }>;
  },
  optional: {
    tracker?: Tracker;
    reporter?: Pick<ErrorReporter, "record">;
    observability?: ObservabilityPort;
    setupBase?: string;
    copyUpdates?: (preview: boolean) => SiteCopyUpdatePorts;
    /** Folder of the site this process serves, so a match can say which copy is this one. */
    servedDir?: string;
    report?: (required: { importId: string; status: string }) => void;
  } = {},
): SiteImportBackend & { previewCopy?: SiteImportBackend["stageCopyUpdate"] } {
  const { workspace, savedKeys, startSite } = required;
  const directory = join(workspace.config({}).appData, "site-imports", required.workspaceId);
  const clock = { nowMs: () => Date.now() };
  const payloadFs = createSiteImportPayloadFs({});
  const { authority, backfill } = bindImportHistory({ directory, clock, payloadFs });
  const reporter = optional.reporter ?? processIncidentReporter;
  const start = bindImportedSiteStart({ startSite }, optional);
  // Binds Jini's site import registry to this host's node durable-JSON files and file lock.
  const registry = new class extends SiteImportRegistry {
    override put({ row }: { row: SiteImportRecord }): void {
      start.project({ row });
      super.put({ row });
    }
  }({ directory, history: authority.history, payload: {
    fs: payloadFs, clock, lock: { withFileLock },
    // Typed here: the published registry types its `payload` as an index into a private member,
    // which declaration emit erases (NEEDS-JINI: export the payload-ports type by name).
    readJsonAt: ({ file }: { file: string }, _optional = {}) => createDurableJsonFile({ ...createNodeDurableJsonPorts({}), filePath: file, notices: { prefix: "Site imports", lockTimeout: () => "Import registry is busy." } }).read({}),
    writeJsonAt: ({ file, value }: { file: string; value: unknown }, _optional = {}) => createDurableJsonFile({ ...createNodeDurableJsonPorts({}), filePath: file, notices: { prefix: "Site imports", lockTimeout: () => "Import registry is busy." } }).write({ value }),
  } }, { reporter });
  const args: Parameters<typeof createSiteImportBackend>[0] & { backfill: ReturnType<typeof bindSiteImportBackfill> } = {
    registry, backfill, authority,
    workspace, createSite, startSite: start.startSite,
    restoreStagedImport: async (input, options) => {
      await restoreStagedImport({ ...input, savedKeys }, options);
      if (!await forkMatchingImport(workspace, input.root, input.dir, reporter)) await recordImportedCopy(input, options?.signal);
    },
    reader: createShareArchiveReader({ yauzl }),
    http: createDefaultHttpClient({ policy: SITE_IMPORT_EGRESS_POLICY }, { observability: optional.observability }),
    sanitize: rebuildImportDatabase,
    schema: runtimeSchemaVersion(),
    themeChecks: THEME_PLACEMENT_CHECKS,
    ...(optional.reporter ? { reporter: optional.reporter } : {}),
    ...(optional.tracker ? { tracker: optional.tracker } : {}),
    ...(optional.setupBase ? { setupBase: optional.setupBase } : {}),
  };
  const bind = (preview: boolean) => createSiteImportBackend(args, {
    ...(optional.report ? { report: optional.report } : {}),
    ...(optional.copyUpdates ? { copyUpdates: optional.copyUpdates(preview) } : {}),
  });
  const backend = bind(false);
  return {
    ...backend,
    previewCopy: optional.copyUpdates ? bind(true).stageCopyUpdate : undefined,
    async importBackup(input, options): Promise<CopyImportView> {
      const view = await backend.importBackup(input, options);
      if (view.status !== "needs-owner") return view;
      const matches = await matchingSites(workspace, registry.stagePath(view), reporter, optional.servedDir);
      return matches.length ? { ...view, matches, choices: ["update", "new"] } : view;
    },
  };
}

type StartImportedSite = Parameters<typeof composeSiteImportBackend>[0]["startSite"];

function bindImportedSiteStart(
  { startSite }: { startSite: StartImportedSite },
  { reporter, observability }: Pick<NonNullable<Parameters<typeof composeSiteImportBackend>[1]>, "reporter" | "observability"> = {},
): { startSite: StartImportedSite; project: (required: { row: SiteImportRecord }) => void } {
  let failure: { name: string; message: string } | undefined;
  return {
    async startSite(input) {
      if (!reporter) return startSite(input);
      const tracker = startOperation({ name: "site.import.start", observability });
      try {
        const result = await tracker.run(() => startSite(input));
        if (result.status === "crashed") throw new Error("The imported site stopped during startup.");
        endOnce({ tracker, verdict: { outcome: "completed", failed: false } });
        return result;
      } catch (error) {
        const { errorId } = reporter.record({ error, tracker, operation: "site.import.start", step: "Start the imported site" });
        endOnce({ tracker, verdict: { outcome: "failed", failed: true } });
        failure = { name: input.name, message: `Site created with its owner. Start it from Sites to open admin. Contact support with error ID ${errorId}.` };
        return { adminUrl: null, status: "stopped" };
      }
    },
    project({ row }) {
      if (!failure || row.status !== "ready" || row.newSiteName !== failure.name) return;
      // The engine calls start while holding the import lock, then writes this same row and
      // projects its response. Use the existing error field for both the reply and stored replay.
      row.error = failure.message;
      failure = undefined;
    },
  };
}

/** Bind fresh history sessions, backfill and the opener to one policy and integrity memo. */
function bindImportHistory({ directory, clock, payloadFs }: {
  directory: string;
  clock: { nowMs: () => number };
  payloadFs: ReturnType<typeof createSiteImportPayloadFs>;
}) {
  const policy: ImportHistoryPolicy = { cutoverPolicy: "rollback", historyVisibleMs: 2_592_000_000, replayFenceMs: 31_536_000_000, legacyRetireMs: 2_592_000_000, sweepOnClockRollback: false };
  const open = ({ file, options }: { file: string; options: { readonly?: boolean; fileMustExist?: boolean } }, _optional: Record<string, never> = {}) => openNativeSqlite(file, options);
  const checkIntegrity = ({ db }: { db: SqliteSyncClient; file: string }, _optional: Record<string, never> = {}) => {
    if (!sqliteQuickCheckPasses({ db })) throw new ImportHistoryUnavailable({ code: "IMPORT_HISTORY_DAMAGED", status: 503, message: "Import history could not be read. Imports are paused and nothing was changed. Contact support with this error ID." });
  };
  // One memo per composed backend: the integrity check runs once per file+db_id for this backend's lifetime, not per open.
  const integrityMemo = createImportIndexIntegrityMemo({});
  const backfill = bindSiteImportBackfill({ directory, fs: payloadFs, clock, policy,
    openCandidate: (_required, _optional = {}) => {
      const file = join(directory, "site-imports.db");
      if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, "wx", 0o600));
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) throw new ImportHistoryUnavailable({ code: "IMPORT_HISTORY_DAMAGED", status: 503, message: "Import history could not be read. Imports are paused and nothing was changed. Contact support with this error ID." });
      return openImportIndex({ file, open: (file, options) => open({ file, options }), clock, policy, integrityMemo,
        checkIntegrity,
      });
    },
    log: ({ message, counts }, _optional = {}) => console.warn("[site-backup]", message, counts),
  });
  // One policy object drives every authority session, the opener and the backfill, so they never disagree.
  // Fresh scoped handles per resolution: no long-lived client joins the content-store shutdown list.
  const authority = bindSiteImportIndexState({ directory, policy, clock, fs, open, backfill, checkIntegrity,
    log: ({ message }, _optional = {}) => console.warn("[site-backup]", message),
  });
  return { authority, backfill };
}
