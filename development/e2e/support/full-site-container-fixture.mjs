/** Synthetic data only. Mounted into an already built Tovu image by the opt-in proof runner. */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const SITE_NAME = "deployment-proof";
const SITE_DIR = `/workspace/Tovu/sites/${SITE_NAME}`;
const STOCK_DIR = `/proof/stock/${SITE_NAME}`;

/** Use the real blob-key layout so the runtime's stock-upload hydrator consumes these bytes. */
export function proofBlobKey({ marker }, _optional = {}) {
  const hash = createHash("sha256").update(marker).digest("hex");
  return `ws/workspace-local/blobs/${hash.slice(0, 2)}/${hash}`;
}

/** Native SQL is fixture setup, not an alternative authoring API. Keep the existing root slug. */
export function writeProofContent({ db, uploadsDir, marker }, _optional = {}) {
  const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: marker }] }] });
  const saved = db.prepare("UPDATE posts SET title = ?, body_json = ?, status = 'published', version = version + 1, updated_at = ? WHERE id = 'page-root'")
    .run(marker, body, new Date().toISOString());
  if (saved.changes !== 1) throw new Error("Container proof homepage is absent from the seed");
  const file = join(uploadsDir, proofBlobKey({ marker }));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, marker);
}

function blobMatches({ uploadsDir, marker }, _optional = {}) {
  const file = join(uploadsDir, proofBlobKey({ marker }));
  return existsSync(file) && readFileSync(file).equals(Buffer.from(marker));
}

/** Return verdicts only: never emit database rows, content, credentials or raw driver errors. */
export function readProofContent({ db, uploadsDir, marker, freshMarker }, _optional = {}) {
  const row = db.prepare("SELECT body_json FROM posts WHERE id = 'page-root'").get();
  const databaseOk = db.pragma("quick_check", { simple: true }) === "ok"
    && row?.body_json.includes(marker) === true
    && (freshMarker === marker || !row.body_json.includes(freshMarker));
  return { databaseOk, seedUploadOk: blobMatches({ uploadsDir, marker: freshMarker }),
    addedUploadOk: blobMatches({ uploadsDir, marker }) };
}

async function seed({ marker }, _optional = {}) {
  // A nonempty volume could hide a broken first-boot hydrator. Never pre-populate the sites mount.
  if (readdirSync("/proof/sites").length) throw new Error("Container proof requires an empty sites volume");
  const owner = statSync("/workspace/Tovu/sites");
  chownSync("/proof/sites", owner.uid, owner.gid);
  mkdirSync(STOCK_DIR, { recursive: true });
  const { openSiteContentDb } = await import("../../../dist/src/server/runtime/composition/open-site-content-db.js");
  const db = await openSiteContentDb({ dbPath: join(STOCK_DIR, "content.seed.db") });
  try {
    writeProofContent({ db: db.$client, uploadsDir: join(STOCK_DIR, "uploads"), marker });
    db.$client.pragma("wal_checkpoint(TRUNCATE)");
  } finally { db.$client.close(); }
  chmodSync(join(STOCK_DIR, "content.seed.db"), 0o644);
}

async function main({ args }, _optional = {}) {
  const [action, marker, freshMarker = marker] = args;
  if (!marker || !["seed", "edit", "observe"].includes(action)) throw new Error("Expected seed, edit or observe and a synthetic marker");
  if (action === "seed") return seed({ marker });
  const db = new Database(join(SITE_DIR, "content.db"), { fileMustExist: true, readonly: action === "observe" });
  try {
    db.pragma("busy_timeout = 5000");
    const required = { db, uploadsDir: join(SITE_DIR, "uploads"), marker, freshMarker };
    if (action === "edit") writeProofContent(required);
    else console.log(JSON.stringify(readProofContent(required)));
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main({ args: process.argv.slice(2) }).catch(() => {
    console.error("Container proof fixture failed; check the compiled boot opener, database and upload verdicts");
    process.exitCode = 1;
  });
}
