import assert from "node:assert/strict";
import test from "node:test";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCodexTranscriptAudit } from "../support/codex-credential-audit.js";

const ids = ["12345678-1234-4234-8234-123456789001", "12345678-1234-4234-8234-123456789002", "12345678-1234-4234-8234-123456789003"];
const canary = "unit-only-supabase-token-never-include-in-errors";

async function fixture(_required = {}, _optional = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "t07-codex-audit-"));
  const cliRoot = path.join(root, "cli"), siteDir = path.join(root, "site");
  await mkdir(cliRoot); await mkdir(siteDir);
  return { root, cliRoot, siteDir, async dispose() { await rm(root, { recursive: true, force: true }); } };
}

async function rollout({ cliRoot, cwd, id = ids[0], store = "sessions", tail = "" }: {
  cliRoot: string; cwd: string; id?: string; store?: string; tail?: string;
}, _optional = {}) {
  const dir = path.join(cliRoot, store, "2026", "11", "30");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-11-30T10-00-00-${id}.jsonl`);
  await writeFile(file, JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n" + tail);
  return file;
}

async function exists({ file }: { file: string }, _optional = {}) {
  return lstat(file).then(() => true, error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  });
}

test("Codex active and archived rollouts are inspected before exact owned-file cleanup", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.cliRoot, "auth.json"), "operator-auth");
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const active = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir });
    const archived = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, id: ids[1], store: "archived_sessions" });
    let inspected = false;
    await audit.finish({ siteDir: f.siteDir, inspect: async () => {
      assert.equal(await exists({ file: active }), true);
      assert.equal(await exists({ file: archived }), true);
      inspected = true;
    } });
    assert.equal(inspected, true);
    assert.equal(await exists({ file: active }), false);
    assert.equal(await exists({ file: archived }), false);
    assert.equal(await readFile(path.join(f.cliRoot, "auth.json"), "utf8"), "operator-auth");
    assert.equal(await exists({ file: path.dirname(active) }), true, "shared date folders survive");
  } finally { await f.dispose(); }
});

test("Codex audit preserves prior, moved, copied and unrelated sessions", async () => {
  const f = await fixture();
  try {
    const prior = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir });
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const moved = path.join(f.cliRoot, "archived_sessions", path.basename(prior));
    await mkdir(path.dirname(moved)); await rename(prior, moved);
    await mkdir(path.dirname(prior), { recursive: true }); await copyFile(moved, prior);
    const unrelated = await rollout({ cliRoot: f.cliRoot, cwd: `${f.siteDir}-other`, id: ids[1] });
    const owned = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, id: ids[2] });
    await audit.finish({ siteDir: f.siteDir, inspect: async () => {} });
    for (const file of [prior, moved, unrelated]) assert.equal(await exists({ file }), true);
    assert.equal(await exists({ file: owned }), false);
  } finally { await f.dispose(); }
});

test("a prior session copied and extended under a fresh path is never owned", async () => {
  const f = await fixture();
  try {
    const prior = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir });
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const copy = path.join(path.dirname(prior), `rollout-copy-${ids[0]}.jsonl`);
    await writeFile(copy, await readFile(prior, "utf8") + JSON.stringify({ type: "event_msg", payload: { text: "resumed" } }) + "\n");
    await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => {} }), /no fresh rollout/);
    assert.equal(await exists({ file: copy }), true);
  } finally { await f.dispose(); }
});

test("a credential hit fails inspection and still removes every verified owned rollout", async () => {
  const f = await fixture();
  try {
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const file = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir,
      tail: JSON.stringify({ type: "response_item", payload: { text: canary } }) + "\n" });
    const second = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, id: ids[1] });
    await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => {
      const bytes = await readFile(file);
      assert.equal(bytes.includes(Buffer.from(canary)), true, "positive exact-byte control");
      throw new Error("Credential bytes reached a CLI transcript; rotate the fixture token.");
    } }), /Credential bytes reached a CLI transcript/);
    assert.equal(await exists({ file }), false);
    assert.equal(await exists({ file: second }), false);
  } finally { await f.dispose(); }
});

test("missing or foreign-only Codex evidence fails after inspection without deleting files", async () => {
  const f = await fixture();
  try {
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const foreign = await rollout({ cliRoot: f.cliRoot, cwd: path.dirname(f.siteDir) });
    let calls = 0;
    await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => { calls++; } }), /no fresh rollout/);
    assert.equal(calls, 1);
    assert.equal(await exists({ file: foreign }), true);
  } finally { await f.dispose(); }
});

test("linked session directories and linked rollouts cannot authorize external deletion", async () => {
  for (const linkDirectory of [true, false]) {
    const f = await fixture();
    try {
      const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
      const outside = path.join(f.root, "outside"); await mkdir(outside);
      const file = await rollout({ cliRoot: outside, cwd: f.siteDir });
      if (linkDirectory) await symlink(path.join(outside, "sessions"), path.join(f.cliRoot, "sessions"), "dir");
      else {
        await mkdir(path.join(f.cliRoot, "sessions"));
        await symlink(file, path.join(f.cliRoot, "sessions", path.basename(file)));
      }
      let inspected = false;
      await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => { inspected = true; } }), /linked session evidence/);
      assert.equal(inspected, true);
      assert.equal(await exists({ file }), true);
    } finally { await f.dispose(); }
  }
});

test("conflicting or malformed owned metadata fails redacted and preserves the uncertain file", async () => {
  for (const tail of [canary, JSON.stringify({ type: "session_meta", payload: { id: ids[1], cwd: canary } })]) {
    const f = await fixture();
    try {
      const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
      const file = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, tail });
      let inspected = false;
      await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => { inspected = true; } }), error => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Codex credential audit/);
        assert.equal(JSON.stringify({ message: error.message, cause: error.cause }).includes(canary), false);
        return true;
      });
      assert.equal(inspected, true);
      assert.equal(await exists({ file }), true);
    } finally { await f.dispose(); }
  }
});

test("a rollout replaced during inspection is retained while other owned cleanup continues", async () => {
  const f = await fixture();
  try {
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const replaced = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir });
    const owned = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, id: ids[1] });
    await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => {
      await writeFile(replaced, canary);
    } }), /changed before cleanup/);
    assert.equal(await readFile(replaced, "utf8"), canary);
    assert.equal(await exists({ file: owned }), false);
  } finally { await f.dispose(); }
});

test("ambiguous filenames cannot establish Codex session ownership", async () => {
  const f = await fixture();
  try {
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const file = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir });
    const mismatch = path.join(path.dirname(file), `rollout-wrong-${ids[1]}.jsonl`);
    await rename(file, mismatch);
    await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => {} }), /metadata and filename/);
    assert.equal(await exists({ file: mismatch }), true);
  } finally { await f.dispose(); }
});

test("a linked replacement cannot redirect cleanup and does not prevent other owned removal", async () => {
  const f = await fixture();
  try {
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const file = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir });
    const other = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, id: ids[1] });
    const outside = path.join(f.root, "operator.txt"); await writeFile(outside, "operator-data");
    await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => {
      await rm(file); await symlink(outside, file);
    } }), /changed before cleanup/);
    assert.equal((await lstat(file)).isSymbolicLink(), true);
    assert.equal(await readFile(outside, "utf8"), "operator-data");
    assert.equal(await exists({ file: other }), false);
  } finally { await f.dispose(); }
});

test("ownership discovery failure still scans evidence and cleans other verified rollouts", async () => {
  const f = await fixture();
  try {
    const audit = await createCodexTranscriptAudit({ cliRoot: f.cliRoot });
    const uncertain = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, tail: canary });
    const owned = await rollout({ cliRoot: f.cliRoot, cwd: f.siteDir, id: ids[1] });
    let inspected = false;
    await assert.rejects(audit.finish({ siteDir: f.siteDir, inspect: async () => { inspected = true; } }), /malformed owned session records/);
    assert.equal(inspected, true);
    assert.equal(await exists({ file: uncertain }), true);
    assert.equal(await exists({ file: owned }), false);
  } finally { await f.dispose(); }
});
