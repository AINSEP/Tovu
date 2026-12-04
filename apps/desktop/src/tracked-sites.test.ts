/**
 * @file Coverage for `tracked-sites.ts` — the tracked-project JSON store the Projects screen's
 * list is built from.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SITE_ORIGIN, normalizeOrigin, sitesFilePath, readTrackedSites, trackSite, untrackSite, seedDevFallbackSite, retireDevFallbackSite, isSiteDirKnown, migrateLegacyDismissals, discoverSiteDirs, adoptDiscoveredSites, readProjectsFile, updateProjectsFile } from "./tracked-sites.ts";
import { writeTrackedSites } from "./test-support/tracked-sites.ts";
import { classifySiteDir } from "./site-dir-store.ts";
import { createTempDirAllocator } from "../../../development/test-support/temp-dir.ts";

const makeTempDir = createTempDirAllocator({ registerCleanup: after });

function tempDir(): string {
  return makeTempDir({ prefix: "tovu-desktop-tracked-sites-" });
}

test("T-2a.14 the tracked-list writer invalidates added rows before publishing, and a refusal publishes nothing", () => {
  const projectsPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-tracked-")), "projects.json");
  trackSite({ projectsPath, siteDir: "/sites/kept", beforeAddedRows: () => {} });
  const seen: { rows: string[]; onDisk: string[] }[] = [];
  const beforeAddedRows = ({ rows }: { rows: readonly { siteDir: string }[] }) => {
    seen.push({ rows: rows.map((row) => row.siteDir), onDisk: readTrackedSites({ projectsPath }).map((row) => row.siteDir) });
  };
  updateProjectsFile({ projectsPath, beforeAddedRows, change: (current) => ({ rows: [...current.rows, { siteDir: "/sites/new", createdAt: "2026-11-25T00:00:00.000Z", origin: SITE_ORIGIN.adopted }], dismissed: current.dismissed }) });
  assert.deepEqual(seen, [{ rows: ["/sites/new"], onDisk: ["/sites/kept"] }], "only the added row, and before the durable write");

  assert.throws(() => trackSite({ projectsPath, siteDir: "/sites/refused", beforeAddedRows: () => { throw new Error("ledger busy"); } }), /ledger busy/);
  assert.deepEqual(readTrackedSites({ projectsPath }).map((row) => row.siteDir), ["/sites/kept", "/sites/new"]);
});

test("sitesFilePath joins the fixed file name onto the given userData dir", () => {
  assert.equal(sitesFilePath({ userDataDir: "/a/b" }), path.join("/a/b", "desktop-projects.json"));
});

test("readTrackedSites returns an empty list when the file does not exist yet", () => {
  const dir = tempDir();
  assert.deepEqual(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir: dir }) }), []);
});

test("readTrackedSites treats malformed JSON as empty rather than throwing", () => {
  const dir = tempDir();
  const file = sitesFilePath({ userDataDir: dir });
  fs.writeFileSync(file, "not json");
  assert.deepEqual(readTrackedSites({ projectsPath: file }), []);
});

test("readTrackedSites drops rows missing a siteDir or createdAt string", () => {
  const dir = tempDir();
  const file = sitesFilePath({ userDataDir: dir });
  fs.writeFileSync(
    file,
    JSON.stringify({ projects: [{ siteDir: "/a" }, { createdAt: "x" }, { siteDir: "/b", createdAt: "2026-01-01" }, "garbage"] }),
  );
  // `origin` is added by the read itself: a row written before provenance existed reads as
  // `adopted`, the value that forbids erasing its directory. See `normalizeOrigin`.
  assert.deepEqual(readTrackedSites({ projectsPath: file }), [{ siteDir: "/b", createdAt: "2026-01-01", origin: "adopted" }]);
});

test("trackSite adds a new row and persists it", () => {
  const dir = tempDir();
  const file = sitesFilePath({ userDataDir: dir });
  const rows = trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.siteDir, "/sites/a");
  assert.equal(typeof rows[0]!.createdAt, "string");
  assert.deepEqual(readTrackedSites({ projectsPath: file }), rows);
});

test("trackSite is idempotent — re-tracking the same dir does not duplicate or bump it", () => {
  const dir = tempDir();
  const file = sitesFilePath({ userDataDir: dir });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  const first = readTrackedSites({ projectsPath: file })[0];
  const rows = trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], first);
});

test("untrackSite removes only the named row", () => {
  const dir = tempDir();
  const file = sitesFilePath({ userDataDir: dir });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/b" });
  const rows = untrackSite({ projectsPath: file, siteDir: "/sites/a" });
  assert.deepEqual(rows.map((r) => r.siteDir), ["/sites/b"]);
});

test("untrackSite is a no-op, not an error, on a dir that was never tracked", () => {
  const dir = tempDir();
  const file = sitesFilePath({ userDataDir: dir });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  const rows = untrackSite({ projectsPath: file, siteDir: "/sites/never-tracked" });
  assert.deepEqual(rows.map((r) => r.siteDir), ["/sites/a"]);
});

test("writeTrackedSites creates the parent directory if it does not exist", () => {
  const dir = tempDir();
  const nested = path.join(dir, "nested", "deeper");
  const file = sitesFilePath({ userDataDir: nested });
  writeTrackedSites({ beforeAddedRows: () => {}, projectsPath: file, rows: [{ siteDir: "/x", createdAt: "2026-01-01" }] });
  assert.deepEqual(readTrackedSites({ projectsPath: file }), [{ siteDir: "/x", createdAt: "2026-01-01", origin: "adopted" }]);
});

test("seedDevFallbackSite tracks the fallback dir on a truly fresh install", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const classifySiteDir = () => "site" as const;
  const seeded = seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir });
  assert.equal(seeded, true);
  assert.deepEqual(
    readTrackedSites({ projectsPath: file }).map((r) => r.siteDir),
    ["/repo/sites/tovu-com"],
  );
});

test("seedDevFallbackSite does nothing when the fallback dir does not classify as a site", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const classifySiteDir = () => "occupied" as const;
  const seeded = seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir });
  assert.equal(seeded, false);
  assert.deepEqual(readTrackedSites({ projectsPath: file }), []);
});

// CHANGED BEHAVIOUR, recorded rather than quietly dropped. Both assertions below used to read the
// other way, because the seed's guard was `fs.existsSync(projectsPath)`: any registry file at all,
// however it got there, blocked the seed forever. That over-blocked — an install that had tracked
// one unrelated folder could never be shown the dev fallback — and it is half of why a site created
// outside the shell was invisible. The guard is now per-directory (`isSiteDirKnown`), and the
// property the old check bought is carried by a recorded dismissal instead; the two tests that pin
// THAT down are "never re-seeds a dev fallback the operator removed" and the
// `migrateLegacyDismissals` pair below.
test("seedDevFallbackSite seeds into an empty current-format file — an empty list is not a removal", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  writeTrackedSites({ beforeAddedRows: () => {}, projectsPath: file, rows: [] });
  const seeded = seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" });
  assert.equal(seeded, true);
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((r) => r.siteDir), ["/repo/sites/tovu-com"]);
  // ...and the shape that IS a removal still blocks it, which is the distinction the old
  // file-existence check could not draw.
  untrackSite({ projectsPath: file, siteDir: "/repo/sites/tovu-com" });
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" }), false);
});

test("seedDevFallbackSite is not blocked by an unrelated tracked project", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/other" });
  const seeded = seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" });
  assert.equal(seeded, true);
  assert.deepEqual(
    readTrackedSites({ projectsPath: file }).map((r) => r.siteDir),
    ["/sites/other", "/repo/sites/tovu-com"],
  );
});

test("retireDevFallbackSite drops only the seeded fallback row once it is no longer a site, without dismissing it", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/other" });
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-dev", classifySiteDir: () => "site" }), true);
  assert.equal(retireDevFallbackSite({ projectsPath: file, devFallbackDir: "/repo/sites/tovu-dev", classifySiteDir: () => "site" }), false);
  assert.equal(retireDevFallbackSite({ projectsPath: file, devFallbackDir: "/repo/sites/tovu-dev", classifySiteDir: () => "empty" }), true);
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((r) => r.siteDir), ["/sites/other"]);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, []);
  // A site appearing there again is offered again; a created row is never retired.
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-dev", classifySiteDir: () => "site" }), true);
  untrackSite({ projectsPath: file, siteDir: "/repo/sites/tovu-dev" }); trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/repo/sites/tovu-dev" }, { origin: SITE_ORIGIN.created });
  assert.equal(retireDevFallbackSite({ projectsPath: file, devFallbackDir: "/repo/sites/tovu-dev", classifySiteDir: () => "empty" }), false);
});

// --- provenance (2026-09-06) ---------------------------------------------------------------
//
// A row's `origin` is what `project-delete-guard.ts` consults before `handleDelete` is allowed to
// recursively erase a directory. Every rule below therefore fails toward NOT deleting.

test("normalizeOrigin only ever accepts the literal 'created' — everything else reads as adopted", () => {
  assert.equal(normalizeOrigin({ origin: "created" }), SITE_ORIGIN.created);
  for (const rejected of [undefined, null, "", "Created", "adopted", "seeded", 1, true, {}, ["created"]]) {
    assert.equal(normalizeOrigin({ origin: rejected }), SITE_ORIGIN.adopted, `${JSON.stringify(rejected)} must not read as created`);
  }
});

test("trackSite defaults to adopted when no provenance is stated", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const rows = trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  assert.equal(rows[0]!.origin, SITE_ORIGIN.adopted);
});

test("trackSite records 'created' only when the caller says so", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" }, { origin: SITE_ORIGIN.created });
  assert.equal(readTrackedSites({ projectsPath: file })[0]!.origin, SITE_ORIGIN.created);
});

test("trackSite never upgrades an existing adopted row to created", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" }, { origin: SITE_ORIGIN.adopted });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" }, { origin: SITE_ORIGIN.created });
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((r) => r.origin), [SITE_ORIGIN.adopted]);
});

test("seedDevFallbackSite marks its seeded row adopted — it never created that folder", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" as const });
  assert.deepEqual(readTrackedSites({ projectsPath: file }), [
    { siteDir: "/repo/sites/tovu-com", createdAt: readTrackedSites({ projectsPath: file })[0]!.createdAt, origin: SITE_ORIGIN.adopted },
  ]);
});

// ---------------------------------------------------------------------------------------------
// Dismissals, the legacy-format migration, and on-disk discovery.
//
// The property under test throughout: **a project the operator removed on purpose must never be
// re-added by anything automatic** — not the dev-fallback seed, not the boot scan, not a rescan.
// Before dismissals were recorded, the seed enforced that with `fs.existsSync(projectsPath)`,
// which also blocked every legitimate case (a registry file exists, so nothing is ever seeded or
// discovered again). These cover the replacement.
// ---------------------------------------------------------------------------------------------

/** A directory `classifySiteDir` will call a real site: both marker files present. */
function siteFolder(parent: string, name: string): string {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name }));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), "{}");
  return dir;
}

test("untrackSite records the removal, so the operator's 'no' outlives the row", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  untrackSite({ projectsPath: file, siteDir: "/sites/a" });
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/a"]);
  assert.deepEqual(readTrackedSites({ projectsPath: file }), []);
});

test("untrackSite does not duplicate a dismissal when the same dir is removed twice", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  untrackSite({ projectsPath: file, siteDir: "/sites/a" });
  untrackSite({ projectsPath: file, siteDir: "/sites/a" });
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/a"]);
});

test("trackSite clears a dismissal — explicitly adding a folder back is the operator asking for it", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  untrackSite({ projectsPath: file, siteDir: "/sites/a" });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, []);
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((r) => r.siteDir), ["/sites/a"]);
});

test("a plain row write preserves the dismissal list rather than dropping it", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  untrackSite({ projectsPath: file, siteDir: "/sites/a" });
  writeTrackedSites({ beforeAddedRows: () => {}, projectsPath: file, rows: [{ siteDir: "/sites/b", createdAt: "2026-01-01", origin: "adopted" }] });
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/a"]);
});

test("isSiteDirKnown is true for a tracked dir, true for a dismissed one, false otherwise", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/tracked" });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/removed" });
  untrackSite({ projectsPath: file, siteDir: "/sites/removed" });
  assert.equal(isSiteDirKnown({ projectsPath: file, siteDir: "/sites/tracked" }), true);
  assert.equal(isSiteDirKnown({ projectsPath: file, siteDir: "/sites/removed" }), true);
  assert.equal(isSiteDirKnown({ projectsPath: file, siteDir: "/sites/never-seen" }), false);
});

test("seedDevFallbackSite now seeds into an EXISTING registry file that has never tracked the dir", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/something-else" });
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" }), true);
  assert.ok(readTrackedSites({ projectsPath: file }).some((r) => r.siteDir === "/repo/sites/tovu-com"));
});

test("seedDevFallbackSite never re-seeds a dev fallback the operator removed", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" });
  untrackSite({ projectsPath: file, siteDir: "/repo/sites/tovu-com" });
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" }), false);
  assert.deepEqual(readTrackedSites({ projectsPath: file }), []);
});

test("seedDevFallbackSite does not re-seed a dir it already tracks", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" });
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" }), false);
  assert.equal(readTrackedSites({ projectsPath: file }).length, 1);
});

test("migrateLegacyDismissals reads a pre-dismissals file that dropped the seed as a deliberate removal", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  // Exactly what the old `untrackSite` left behind: rows, no `dismissed` key at all.
  fs.writeFileSync(file, JSON.stringify({ projects: [] }));
  assert.deepEqual(migrateLegacyDismissals({ projectsPath: file, devFallbackDir: "/repo/sites/tovu-com" }), ["/repo/sites/tovu-com"]);
  // The property the old `fs.existsSync` guard bought, now bought by a recorded fact instead.
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" }), false);
});

test("migrateLegacyDismissals leaves a legacy file that DOES track the dev fallback alone", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  fs.writeFileSync(
    file,
    JSON.stringify({ projects: [{ siteDir: "/repo/sites/tovu-com", createdAt: "2026-01-01", origin: "adopted" }] }),
  );
  assert.deepEqual(migrateLegacyDismissals({ projectsPath: file, devFallbackDir: "/repo/sites/tovu-com" }), []);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, []);
});

test("migrateLegacyDismissals is a no-op with no registry file — a fresh install has removed nothing", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  assert.deepEqual(migrateLegacyDismissals({ projectsPath: file, devFallbackDir: "/repo/sites/tovu-com" }), []);
  assert.equal(fs.existsSync(file), false);
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" }), true);
});

test("migrateLegacyDismissals does not re-fire on an already-migrated file", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  fs.writeFileSync(file, JSON.stringify({ projects: [], dismissed: [] }));
  assert.deepEqual(migrateLegacyDismissals({ projectsPath: file, devFallbackDir: "/repo/sites/tovu-com" }), []);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, []);
  // A second run must not manufacture a tombstone for a dir the operator has simply never seen.
  assert.equal(seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath: file, devFallbackDir: "/repo/sites/tovu-com", classifySiteDir: () => "site" }), true);
});

test("a file whose projects is not a list is damaged, not empty: no rows, but its dismissals survive", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  fs.writeFileSync(file, JSON.stringify({ projects: { "/sites/a": true }, dismissed: ["/sites/gone", 7] }));

  const read = readProjectsFile({ projectsPath: file });

  assert.equal(read.state, "unreadable");
  assert.deepEqual(read.rows, []);
  assert.deepEqual(read.dismissed, ["/sites/gone"]);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/gone"]);
});

test("a torn file's null and scalar rows are dropped and a recovered row loses its provenance", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const row = { siteDir: "/sites/a", createdAt: "2026-01-01T00:00:00.000Z", origin: "created", siteId: "id-a" };
  // Cut mid-write: the closing brackets never reached the disk.
  fs.writeFileSync(file, `{"projects":[null,5,${JSON.stringify(row)},{"siteDir":"/sites/b","crea`);

  const read = readProjectsFile({ projectsPath: file });

  assert.equal(read.state, "unreadable");
  assert.deepEqual(read.rows, [{ siteDir: "/sites/a", createdAt: "2026-01-01T00:00:00.000Z", origin: SITE_ORIGIN.adopted }]);
});

test("discoverSiteDirs counts already-known folders against the candidate budget too", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-discovery-known-"));
  try {
    fs.mkdirSync(path.join(root, "one"));
    let classified = 0;
    const input = { scanRoots: [root], knownDirs: ["/elsewhere/a", "/elsewhere/b"], classifySiteDir: () => { classified++; return "site" as const; } };
    assert.throws(() => discoverSiteDirs(input, { maxCandidates: 2 }), {
      message: "Sites discovery is limited to 2 entries. Choose smaller sites folders and try again.",
    });
    assert.equal(classified, 0, "an over-budget scan must not produce a partial result");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("discoverSiteDirs refuses a non-positive or non-integer limit before touching the disk", () => {
  let classified = 0;
  const input = { scanRoots: ["/does/not/matter"], knownDirs: [], classifySiteDir: () => { classified++; return "site" as const; } };
  for (const limits of [{ maxCandidates: 0 }, { maxCandidates: 1.5 }, { maxRoots: 0 }, { maxRoots: Number.NaN }]) {
    assert.throws(() => discoverSiteDirs(input, limits), { message: "Sites discovery limits must be positive integers." }, JSON.stringify(limits));
  }
  assert.equal(classified, 0);
});

test("discoverSiteDirs finds a real site one level under a scan root", () => {
  const root = path.join(tempDir(), "sites");
  const alpha = siteFolder(root, "alpha");
  assert.deepEqual(discoverSiteDirs({ scanRoots: [root], knownDirs: [], classifySiteDir }), [alpha]);
});

test("discoverSiteDirs enforces exact candidate and root bounds before classification", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-discovery-bound-"));
  try {
    fs.mkdirSync(path.join(root, "one")); fs.mkdirSync(path.join(root, "two"));
    let classified = 0;
    const input = { scanRoots: [root], knownDirs: [], classifySiteDir: () => { classified++; return "site" as const; } };
    assert.equal(discoverSiteDirs(input, { maxCandidates: 2 }).length, 2);
    classified = 0;
    assert.throws(() => discoverSiteDirs(input, { maxCandidates: 1 }), {
      message: "Sites discovery is limited to 1 entries. Choose smaller sites folders and try again.",
    });
    assert.equal(classified, 0, "an over-budget scan must not produce a partial result");
    assert.throws(() => discoverSiteDirs({ ...input, scanRoots: [root, root] }, { maxRoots: 1 }), {
      message: "Sites discovery is limited to 1 folders. Remove unused sites folders and try again.",
    });
    assert.throws(() => discoverSiteDirs({ ...input, scanRoots: ['/'] }), {
      message: "Sites folder is too broad: /. Choose a specific folder containing your Tovu websites.",
    });
    assert.equal(classified, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("discoverSiteDirs ignores an empty folder, a half-initialized site, and a plain file", () => {
  const root = path.join(tempDir(), "sites");
  fs.mkdirSync(path.join(root, "empty"), { recursive: true });
  fs.mkdirSync(path.join(root, "half"), { recursive: true });
  fs.writeFileSync(path.join(root, "half", "config.json"), "{}");
  fs.writeFileSync(path.join(root, "loose-file.txt"), "hi");
  assert.deepEqual(discoverSiteDirs({ scanRoots: [root], knownDirs: [], classifySiteDir }), []);
});

test("discoverSiteDirs does not descend past one level", () => {
  const root = path.join(tempDir(), "sites");
  const buried = siteFolder(path.join(root, "nested"), "deep");
  assert.equal(discoverSiteDirs({ scanRoots: [root], knownDirs: [], classifySiteDir }).includes(buried), false);
});

test("discoverSiteDirs tolerates a scan root that does not exist", () => {
  const root = path.join(tempDir(), "sites");
  const alpha = siteFolder(root, "alpha");
  assert.deepEqual(
    discoverSiteDirs({ scanRoots: ["/no/such/root", root], knownDirs: [], classifySiteDir }),
    [alpha],
  );
});

test("discoverSiteDirs merges knownDirs, filters non-sites out of them, and dedupes", () => {
  const root = path.join(tempDir(), "sites");
  const alpha = siteFolder(root, "alpha");
  const outside = siteFolder(tempDir(), "elsewhere");
  assert.deepEqual(
    discoverSiteDirs({ scanRoots: [root], knownDirs: [alpha, outside, "/gone"], classifySiteDir }),
    [alpha, outside].sort(),
  );
});

test("adoptDiscoveredSites tracks an untracked site dir and reports it", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  assert.deepEqual(adoptDiscoveredSites({ beforeAddedRows: () => {}, projectsPath: file, siteDirs: ["/sites/a", "/sites/b"] }), ["/sites/a", "/sites/b"]);
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((r) => r.siteDir), ["/sites/a", "/sites/b"]);
});

test("adoptDiscoveredSites records every discovery as ADOPTED — it created none of them", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  adoptDiscoveredSites({ beforeAddedRows: () => {}, projectsPath: file, siteDirs: ["/sites/a"] });
  assert.equal(readTrackedSites({ projectsPath: file })[0]!.origin, SITE_ORIGIN.adopted);
});

test("adoptDiscoveredSites skips a dir the operator removed, and leaves the dismissal in place", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  untrackSite({ projectsPath: file, siteDir: "/sites/a" });
  assert.deepEqual(adoptDiscoveredSites({ beforeAddedRows: () => {}, projectsPath: file, siteDirs: ["/sites/a"] }), []);
  assert.deepEqual(readTrackedSites({ projectsPath: file }), []);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/a"]);
});

test("adoptDiscoveredSites does not duplicate or re-date an already-tracked dir", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  const before = readTrackedSites({ projectsPath: file });
  assert.deepEqual(adoptDiscoveredSites({ beforeAddedRows: () => {}, projectsPath: file, siteDirs: ["/sites/a"] }), []);
  assert.deepEqual(readTrackedSites({ projectsPath: file }), before);
});

test("discoverSiteDirs skips a scan-root child it cannot even stat, and still returns the real sites", () => {
  // D-01, arm 2. The existing guard is `statSync(dir, {throwIfNoEntry: false})` — and
  // `throwIfNoEntry` suppresses ENOENT ALONE. A symlink cycle raises ELOOP out of `statSync`
  // itself, before `classifySiteDir` is ever consulted, so the guard's own line throws and takes
  // the whole boot scan with it.
  const root = makeTempDir({ prefix: "tovu-desktop-discover-" });
  const good = path.join(root, "a-real-site");
  fs.mkdirSync(good);
  fs.writeFileSync(path.join(good, "config.json"), JSON.stringify({ name: "A real site" }));
  fs.writeFileSync(path.join(good, ".site-meta.json"), "{}");
  const loopA = path.join(root, "loop-a");
  const loopB = path.join(root, "loop-b");
  fs.symlinkSync(loopB, loopA);
  fs.symlinkSync(loopA, loopB);

  const found = discoverSiteDirs({ scanRoots: [root], knownDirs: [], classifySiteDir });

  assert.deepEqual(found, [good]);
});

test("discoverSiteDirs skips a candidate whose classifier throws, rather than aborting the scan", () => {
  // The same blast radius one level in: `classifySiteDir` is INJECTED here, so a scan that trusts
  // it not to throw is a scan whose robustness depends on a caller it does not control.
  const root = makeTempDir({ prefix: "tovu-desktop-discover-" });
  const good = path.join(root, "fine");
  const bad = path.join(root, "explodes");
  fs.mkdirSync(good);
  fs.mkdirSync(bad);

  const found = discoverSiteDirs({
    scanRoots: [root],
    knownDirs: [],
    classifySiteDir: ({ dir }) => {
      if (dir === bad) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return "site";
    },
  });

  assert.deepEqual(found, [good]);
});

test("seedDevFallbackSite declines an unreadable fallback instead of aborting boot", () => {
  // D-01, arm 4: this runs one line before `projectDeps` is built, in the same `whenReady()` chain.
  const projectsPath = sitesFilePath({ userDataDir: tempDir() });
  const notADirectory = path.join(makeTempDir({ prefix: "tovu-desktop-seed-" }), "not-a-dir");
  fs.writeFileSync(notADirectory, "x");

  const seeded = seedDevFallbackSite({ beforeAddedRows: () => {}, projectsPath, devFallbackDir: notADirectory, classifySiteDir: (dir) => {
    throw Object.assign(new Error(`ENOTDIR: not a directory, scandir '${dir}'`), { code: "ENOTDIR" });
  } });

  assert.equal(seeded, false);
  assert.deepEqual(readTrackedSites({ projectsPath }), []);
});

// ---------------------------------------------------------------------------------------------
// A damaged projects file (2026-09-20). This file is USER DATA — every card on the Projects screen —
// so a torn or corrupt copy must never be read as "nothing tracked" and then persisted as that.
// ---------------------------------------------------------------------------------------------

/** What a well-formed projects file held before it was damaged. */
const INTACT_PROJECTS = {
  projects: [
    { siteDir: "/sites/a", createdAt: "2026-01-01T00:00:00.000Z", origin: "created", siteId: "site-a" },
    { siteDir: "/sites/b", createdAt: "2026-01-02T00:00:00.000Z", origin: "adopted" },
  ],
  dismissed: ["/sites/gone"],
};

/** {@link INTACT_PROJECTS} as this module writes it, cut off just after its last dismissal — what a
 *  crash partway through the write used to leave behind. */
function tornProjectsText(): string {
  const whole = JSON.stringify(INTACT_PROJECTS, null, 2);
  return whole.slice(0, whole.indexOf('"/sites/gone"') + '"/sites/gone"'.length);
}

/** Both rows of {@link INTACT_PROJECTS} as a damaged file yields them: provenance dropped, so they
 *  read `adopted` — a recovered row can never authorize erasing a directory. */
const SALVAGED_ROWS = [
  { siteDir: "/sites/a", createdAt: "2026-01-01T00:00:00.000Z", origin: "adopted" },
  { siteDir: "/sites/b", createdAt: "2026-01-02T00:00:00.000Z", origin: "adopted" },
];

/** Every `<file>.corrupt-<ms>` beside `filePath`, by full path. */
function asideCopies(filePath: string): string[] {
  const dir = path.dirname(filePath);
  return fs.readdirSync(dir).filter((name) => name.startsWith(`${path.basename(filePath)}.corrupt-`)).map((name) => path.join(dir, name));
}

function projectsQuarantineMessage(filePath: string, asidePath: string): string {
  return `tovu desktop: projects list ${filePath} was unreadable (torn or corrupt). Moved it aside to ${asidePath}; every project that could still be read from it was kept, and anything past the damage is only in that copy.`;
}

test("a torn projects file is not wiped by the next write: every project still readable in it is kept, and the damaged bytes are moved aside", (t) => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const torn = tornProjectsText();
  fs.writeFileSync(file, torn);
  const errors = t.mock.method(console, "error", () => {});

  const rows = trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/new" });
  t.mock.restoreAll();

  const added = rows.find((row) => row.siteDir === "/sites/new")!;
  assert.deepEqual(readTrackedSites({ projectsPath: file }), [...SALVAGED_ROWS, { siteDir: "/sites/new", createdAt: added.createdAt, origin: "adopted" }]);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/gone"], "a removal recorded before the damage stays recorded");
  const aside = asideCopies(file);
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(aside[0]!, "utf8"), torn, "the damaged bytes survive, byte for byte");
  assert.deepEqual(errors.mock.calls.map((call) => call.arguments[0]), [projectsQuarantineMessage(file, aside[0]!)]);
});

test("before anything is written, readers already show what a torn projects file still holds — and reading changes nothing on disk", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const torn = tornProjectsText();
  fs.writeFileSync(file, torn);

  assert.deepEqual(readTrackedSites({ projectsPath: file }), SALVAGED_ROWS);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/gone"]);
  assert.equal(isSiteDirKnown({ projectsPath: file, siteDir: "/sites/gone" }), true);
  assert.equal(fs.readFileSync(file, "utf8"), torn);
  assert.deepEqual(asideCopies(file), []);
});

test("a projects file torn inside a row keeps every row that ended before the tear", (t) => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const whole = JSON.stringify(INTACT_PROJECTS, null, 2);
  fs.writeFileSync(file, whole.slice(0, whole.indexOf('"2026-01-02')));
  t.mock.method(console, "error", () => {});

  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/new" });

  // `/sites/b` lost its `createdAt` to the tear, so it is not a usable row; the dismissals came after
  // the tear entirely. Both survive only in the moved-aside copy.
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((row) => row.siteDir), ["/sites/a", "/sites/new"]);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, []);
  assert.equal(asideCopies(file).length, 1);
});

test("valid JSON that is not a projects list is moved aside too, not overwritten", (t) => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const wrongShape = JSON.stringify({ projects: "oops", dismissed: ["/sites/gone"] });
  fs.writeFileSync(file, wrongShape);
  t.mock.method(console, "error", () => {});

  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/new" });

  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((row) => row.siteDir), ["/sites/new"]);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/gone"]);
  assert.deepEqual(asideCopies(file).map((aside) => fs.readFileSync(aside, "utf8")), [wrongShape]);
});

test("a change that changes nothing leaves a torn projects file exactly as it is", () => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const torn = tornProjectsText();
  fs.writeFileSync(file, torn);

  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  assert.deepEqual(migrateLegacyDismissals({ projectsPath: file, devFallbackDir: "/sites/dev" }), [], "a damaged file is not a legacy file to migrate");

  assert.equal(fs.readFileSync(file, "utf8"), torn);
  assert.deepEqual(asideCopies(file), []);
});

test("a torn projects file that cannot be moved aside is never written over, and the change is refused out loud", (t) => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  const torn = tornProjectsText();
  fs.writeFileSync(file, torn);
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(fs, "renameSync", () => {
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  });

  assert.throws(() => trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/new" }), {
    message: `The projects list ${file} is damaged and could not be moved aside, so this change was not saved. Nothing was written over it.`,
  });
  t.mock.restoreAll();

  assert.equal(fs.readFileSync(file, "utf8"), torn);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)], "no temp file, no aside copy, no lock left behind");
  // Jini words the reason: its pinned release prints the error's own text, its next one a fixed label.
  const notices = ["Error: EACCES: permission denied", "Error(EACCES)"].map((reason) =>
    `tovu desktop: projects list ${file} is unreadable and could not be moved aside (${reason}). Left untouched; nothing was written over it.`);
  const logged = errors.mock.calls.map((call) => call.arguments[0]);
  assert.equal(logged.length, 1);
  assert.ok(notices.includes(String(logged[0])), `unexpected notice: ${String(logged[0])}`);
});

test("a projects write that dies partway leaves the previous file whole", (t) => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  const before = fs.readFileSync(file, "utf8");
  const realWrite = fs.writeFileSync;
  const crash = t.mock.method(fs, "writeFileSync", (target: fs.PathOrFileDescriptor, data: string) => {
    realWrite(target, data.slice(0, 10));
    throw new Error("simulated crash mid-write");
  });

  assert.throws(() => trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/b" }), /simulated crash mid-write/);
  crash.mock.restore();

  assert.equal(crash.mock.callCount(), 1);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((row) => row.siteDir), ["/sites/a"]);
});

test("a crash between the projects temp write and the rename leaves the previous file whole", (t) => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/a" });
  const before = fs.readFileSync(file, "utf8");
  const crash = t.mock.method(fs, "renameSync", () => {
    throw new Error("simulated crash before rename");
  });

  assert.throws(() => trackSite({ beforeAddedRows: () => {}, projectsPath: file, siteDir: "/sites/b" }), /simulated crash before rename/);
  crash.mock.restore();

  assert.equal(crash.mock.callCount(), 1);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((row) => row.siteDir), ["/sites/a"]);
});

test("adoptDiscoveredSites checks and adds every discovery inside ONE write, so a removal cannot slip between the check and the add", (t) => {
  const file = sitesFilePath({ userDataDir: tempDir() });
  untrackSite({ projectsPath: file, siteDir: "/sites/dismissed" });
  const renames = t.mock.method(fs, "renameSync");

  const adopted = adoptDiscoveredSites({ beforeAddedRows: () => {}, projectsPath: file, siteDirs: ["/sites/one", "/sites/dismissed", "/sites/two", "/sites/one"] });
  t.mock.restoreAll();

  assert.deepEqual(adopted, ["/sites/one", "/sites/two"]);
  assert.equal(renames.mock.callCount(), 1);
  assert.deepEqual(readTrackedSites({ projectsPath: file }).map((row) => row.siteDir), ["/sites/one", "/sites/two"]);
  assert.deepEqual(readProjectsFile({ projectsPath: file }).dismissed, ["/sites/dismissed"]);
});
