import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";

interface Evidence { file: string; identity: string; digest: string; first?: Metadata; problem?: string }
interface Baseline { files: Set<string>; identities: Set<string>; digests: Set<string>; ids: Set<string> }
interface Metadata { id?: unknown; cwd?: unknown }
interface FinishArgs { siteDir: string; inspect: () => Promise<void> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function auditFailure({ detail }: { detail: string }, _optional = {}) {
  return new Error(`Codex credential audit ${detail}; inspect the redacted journey assertions and runner-owned session store.`);
}

function normalizedCwd({ cwd }: { cwd: string }, _optional = {}) {
  const resolved = path.resolve(cwd);
  // The isolated site has already been deleted, so realpath cannot resolve its macOS aliases.
  return process.platform === "darwin" ? resolved.replace(/^\/(var|tmp)\//, "/private/$1/") : resolved;
}

function objectValue({ value }: { value: unknown }, _optional = {}): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function metadata({ line }: { line: string }, _optional = {}): Metadata | undefined {
  try {
    const value = objectValue({ value: JSON.parse(line) });
    if (value?.type !== "session_meta") return;
    const payload = objectValue({ value: value.payload });
    return payload ? { id: payload.id, cwd: payload.cwd } : undefined;
  } catch { return; } // Unknown evidence is scanned, but cannot grant deletion authority.
}

function firstMetadata({ text }: { text: string }, _optional = {}) {
  return metadata({ line: text.split("\n").find(line => line.trim()) ?? "" });
}

async function sessionFiles({ dir, files, issues }: { dir: string; files: string[]; issues: string[] }, _optional = {}): Promise<void> {
  try {
    const stat = await lstat(dir);
    if (stat.isSymbolicLink()) { issues.push("refused linked session evidence"); return; }
    if (!stat.isDirectory()) { issues.push("could not enumerate a session directory"); return; }
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) issues.push("refused linked session evidence");
      else if (entry.isDirectory()) await sessionFiles({ dir: file, files, issues });
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(file);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") issues.push("could not enumerate a session directory");
  }
}

async function readEvidence({ file }: { file: string }, _optional = {}): Promise<Evidence> {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || await realpath(file) !== file) {
      throw auditFailure({ detail: "refused linked session evidence" });
    }
    const bytes = await readFile(file);
    const text = bytes.toString("utf8"), first = firstMetadata({ text });
    return { file, identity: `${stat.dev}:${stat.ino}`, digest: createHash("sha256").update(bytes).digest("hex"),
      first, problem: recordProblem({ text, first }) };
  } catch {
    throw auditFailure({ detail: "could not read a regular session file without following links" });
  }
}

async function inventory({ root }: { root: string }, _optional = {}) {
  const files: string[] = [], issues: string[] = [], evidence: Evidence[] = [];
  for (const name of ["sessions", "archived_sessions"]) await sessionFiles({ dir: path.join(root, name), files, issues });
  for (const file of files) {
    try { evidence.push(await readEvidence({ file })); }
    catch { issues.push("could not read session evidence safely"); }
  }
  return { evidence, issues };
}

function isPrior({ item, baseline }: { item: Evidence; baseline: Baseline }, _optional = {}) {
  const id = item.first?.id;
  return baseline.files.has(item.file) || baseline.identities.has(item.identity)
    || baseline.digests.has(item.digest) || (typeof id === "string" && baseline.ids.has(id.toLowerCase()));
}

function validateIdentity({ item, first }: { item: Evidence; first: Metadata }, _optional = {}) {
  if (typeof first.id !== "string" || !UUID.test(first.id) || !path.basename(item.file).startsWith("rollout-")
    || !path.basename(item.file).endsWith(`-${first.id}.jsonl`)) {
    throw auditFailure({ detail: "found inconsistent metadata and filename" });
  }
}

function recordProblem({ text, first }: { text: string; first?: Metadata }, _optional = {}): string | undefined {
  const lines = text.split("\n").filter(line => line.trim());
  for (const line of lines) {
    let record: Record<string, unknown> | undefined;
    try { record = objectValue({ value: JSON.parse(line) }); }
    catch { return "found malformed owned session records"; }
    if (record?.type === "session_meta") {
      const next = metadata({ line });
      if (next?.id !== first?.id || next?.cwd !== first?.cwd) {
        return "found conflicting owned session metadata";
      }
    }
  }
}

function isOwned({ item, siteDir }: { item: Evidence; siteDir: string }, _optional = {}) {
  const first = item.first;
  if (typeof first?.cwd !== "string" || !path.isAbsolute(first.cwd)) return false;
  if (normalizedCwd({ cwd: first.cwd }) !== normalizedCwd({ cwd: siteDir })) return false;
  validateIdentity({ item, first });
  if (item.problem) throw auditFailure({ detail: item.problem });
  return true;
}

async function cleanupOwned({ owned, issues }: { owned: Evidence[]; issues: string[] }, _optional = {}) {
  // Processes are stopped by the fixture owner. Recheck exact content and inode as a further
  // guard against touching a file replaced by another actor during evidence inspection.
  for (const item of owned) {
    try {
      const current = await readEvidence({ file: item.file });
      if (current.identity !== item.identity || current.digest !== item.digest) {
        issues.push("retained a rollout changed before cleanup"); continue;
      }
      await rm(item.file); // Never recurse into a shared home, session store or date directory.
      try { await lstat(item.file); issues.push("could not verify owned rollout deletion"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") issues.push("could not verify owned rollout deletion"); }
    } catch { issues.push("could not safely remove an owned rollout; it may have changed before cleanup"); }
  }
}

async function finishAudit({ root, baseline, siteDir, inspect }: FinishArgs & { root: string; baseline: Baseline }, _optional = {}) {
  const { evidence, issues } = await inventory({ root });
  const owned: Evidence[] = [];
  for (const item of evidence) {
    if (isPrior({ item, baseline })) continue;
    try { if (isOwned({ item, siteDir })) owned.push(item); }
    catch (error) {
      // All ownership diagnostics are fixed strings, never CLI content or filesystem causes.
      issues.push(error instanceof Error ? error.message : "could not establish session ownership");
    }
  }
  let inspectionFailure: unknown;
  let inspectionFailed = false;
  try {
    try { await inspect(); }
    catch (error) { inspectionFailed = true; inspectionFailure = error; }
    if (!owned.length) issues.push("found no fresh rollout for the disposable site's exact cwd");
  } finally { await cleanupOwned({ owned, issues }); }
  if (issues.length) throw auditFailure({ detail: [...new Set(issues)].join("; ") });
  // The existing leak scanner owns redacted assertions; retain its source/count diagnostics.
  if (inspectionFailed) throw inspectionFailure;
}

/** Tovu live-journey evidence ownership, not a product Codex adapter. The existing byte scanner
 * inspects the entire CLI home, including logs/indexes, before this owner unlinks verified new
 * transcripts. Shared SQLite indexes, logs and auth are never assigned deletion authority.
 */
export async function createCodexTranscriptAudit({ cliRoot }: { cliRoot: string }, _optional = {}) {
  let root: string;
  try { root = await realpath(cliRoot); }
  catch { throw auditFailure({ detail: "could not locate CODEX_HOME; check the runner's authenticated Codex installation" }); }
  const { evidence, issues } = await inventory({ root });
  if (issues.length) throw auditFailure({ detail: [...new Set(issues)].join("; ") });
  const baseline: Baseline = { files: new Set(), identities: new Set(), digests: new Set(), ids: new Set() };
  for (const item of evidence) {
    baseline.files.add(item.file); baseline.identities.add(item.identity); baseline.digests.add(item.digest);
    const id = item.first?.id;
    if (typeof id === "string") baseline.ids.add(id.toLowerCase());
  }
  return { root, finish: (required: FinishArgs, _optional = {}) => finishAudit({ root, baseline, ...required }) };
}
