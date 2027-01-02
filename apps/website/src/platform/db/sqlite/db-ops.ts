import { type DbOpsPort, type RestoreCapability } from "@jini-ai/core/contracts/site/gated-mutations-ports";
import { SqliteDbOpsAdapter as JiniSqliteDbOpsAdapter } from "@jini-ai/db/sqlite";


import { schemaErasedKernel } from "../content-kernel.js";
import { readKernelWatermark } from "@jini-ai/db/watermark/kernel";
import { restoreKeepingDisconnections } from "./keep-disconnected-computers.js";
import { WRITE_WATERMARK_TABLES } from "../write-watermark-tables.js";
import type { ContentDb } from "./content-db.js";
import type { CopyCoordinator } from "@jini-ai/db/sqlite";
import path from "node:path";

/**
 * @file SPEC-016 C-007 / REQ-19–REQ-21 — the SQLite `DbOpsPort` adapter.
 *
 * Purpose:
 * SQLite-backed sites always have a cheap restore mechanism: a whole-file online backup of
 * `content.db` via `better-sqlite3`'s native backup API (SQLite's Online Backup API), which
 * produces a consistent copy even while the source connection has an open WAL.
 *
 * How it relates to the project:
 * The backup/restore mechanics live in `@jini-ai/db/sqlite` — they are
 * genuinely product-independent (online backup, copy-then-atomic-rename, WAL/SHM sidecar
 * cleanup, restore-point artifact naming), and the trickiest code in this folder. What stays
 * here is the part that is Tovu's: this product's `DbOpsPort` shape, and where the watermark
 * lives. The Jini adapter takes that as an injected `readWatermark` rather than importing
 * `core/gated-mutations`, so the package never learns Tovu's schema.
 *
 * Why this file still exists at all rather than the composition root using the Jini class
 * directly: Tovu's `RestoreCapability` union is deliberately wider than the Jini one — it also
 * admits `"unavailable"` and `"external"`, which non-SQLite adapters here need. This class is
 * the seam where the narrow SQLite answer widens into Tovu's port, and it is the only place
 * that conversion happens.
 *
 * Architectural role:
 * Infrastructure adapter for `core/gated-mutations`'s `DbOpsPort`. Only this file (and its
 * Postgres sibling) implement the port; domain code depends on the port, never on this adapter.
 */
export class SqliteDbOpsAdapter implements DbOpsPort {
  // Online-backup, atomic replacement and restart rationale: Jini/packages/db/src/sqlite/db-ops.ts.
  private readonly inner: JiniSqliteDbOpsAdapter;
  private readonly copies: Pick<CopyCoordinator, "runExclusive" | "holdCopy">;
  private readonly filePath: string;
  private readonly live: ContentDb;
  private phase: "restoring" | "restart" | undefined;

  get restorePhase() {
    return this.phase;
  }

  /** `copies` is the coordinator shared with the database-copy retention pass and migration publication. */
  constructor(deps: { db: ContentDb; filePath: string; copies: Pick<CopyCoordinator, "runExclusive" | "holdCopy"> }) {
    this.copies = deps.copies;
    this.filePath = deps.filePath;
    this.live = deps.db;
    this.inner = new JiniSqliteDbOpsAdapter({
      // `$client` is the raw better-sqlite3 handle Drizzle already returns. The package takes the
      // driver connection directly rather than an object with a `$client` property, so Drizzle's
      // naming convention — and Drizzle itself — stays out of its surface entirely.
      connection: deps.db.$client,
      filePath: deps.filePath,
      // Read lazily per capture, not captured at construction — the watermark advances with
      // every gated write, and a restore point must be stamped with its value at capture time
      // (REQ-06), not at wiring time.
      readWatermark: () => readKernelWatermark({ kernel: schemaErasedKernel({ store: deps.db }), tables: WRITE_WATERMARK_TABLES }),
    });
  }

  /**
   * Pure, side-effect-free (REQ-19) — SQLite always reports the same static capability. The
   * infra answer (`cheap`/`file-snapshot`) is a subset of Tovu's wider union, so this widens
   * without converting.
   * @complexity O(1).
   * @overallScore 100
   */
  async getCapabilities(): Promise<{ restorePoint: RestoreCapability }> {
    return this.inner.getCapabilities();
  }

  /**
   * Captures a whole-file online-backup copy of `content.db` (never a partial/logical export,
   * AC-30), stamped with the watermark value at capture time (REQ-06).
   *
   * `optional.directory` moves only the destination; the real source path still drives Jini's
   * disk budget check, including captures used by site sharing.
   *
   * @complexity O(db size) — a full page-by-page backup copy.
   * @overallScore 100
   */
  async captureRestorePoint(required: {
    scopeId: string;
  }, optional: { directory?: string } = {}): Promise<{ artifactRef: string; watermarkAtCapture: number }> {
    // A capture is a publication into its folder: a pruning pass on that folder waits for it to land.
    const opsDir = optional.directory ?? path.dirname(path.resolve(this.filePath));
    return this.copies.runExclusive({ opsDir, work: () => this.inner.captureRestorePoint(required, optional) });
  }

  /**
   * Closes the "ledger-only" disclosed gap (`features/recovery/gated-hooks.ts`'s
   * `buildRestoreHooks`): physically swaps `content.db` for a previously-captured artifact.
   *
   * Crash-safety and the always-`true` `restartRequired` for a real file-backed adapter are
   * documented on the Jini implementation — the short version is that the copy-then-rename is
   * atomic under POSIX rename semantics, and the running process keeps serving from its own
   * descriptor on the now-unlinked old inode until it reopens the path fresh.
   *
   * Computers disconnected since the restore point was taken stay disconnected.
   *
   * @complexity O(db size) — one file copy, one rename, two best-effort unlinks.
   */
  async restoreFromArtifact(required: { artifactRef: string }): Promise<{ restartRequired: boolean }> {
    // Held for the whole delegated restore (access, copy, rename), so no pruner removes the artifact mid-read.
    // An in-memory database has no file to install.
    if (this.filePath === ":memory:") {
      return this.copies.holdCopy({ path: required.artifactRef, work: () => this.inner.restoreFromArtifact(required) });
    }
    if (this.phase) throw new Error("A database restore is already underway or awaiting restart.");

    // Requests already past the serving check and background writers share this connection.
    // Stop them before the first await. A successful swap leaves this handle permanently stale.
    const resume = suspendLiveWrites(this.live);
    this.phase = "restoring";
    try {
      return await this.copies.holdCopy({
        path: required.artifactRef,
        work: () => restoreKeepingDisconnections({
          live: this.live, filePath: this.filePath, artifactRef: required.artifactRef,
          restore: async source => {
            const result = await this.inner.restoreFromArtifact(source);
            // Mark the swap before temporary-file cleanup, which can itself fail.
            if (result.restartRequired) this.phase = "restart";
            return result;
          },
        }),
      });
    } finally {
      if (this.restorePhase === "restoring") {
        resume();
        this.phase = undefined;
      }
    }
  }
}

/** Offline restores can run after the connection was closed. Only undo a mode change we made. */
function suspendLiveWrites(db: ContentDb): () => void {
  const client = db.$client;
  if (!client.open || client.pragma("query_only", { simple: true })) return () => undefined;
  client.pragma("query_only = ON");
  return () => {
    if (client.open) client.pragma("query_only = OFF");
  };
}
