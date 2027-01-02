import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { automaticBackups, expired, policy, type Storage } from "../schedule.js";

const option = { frequency: "hourly", hourly: 1, daily: 0, monthly: 0, secondCopy: false } as const;
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "auto-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let time = Date.UTC(2026, 0, 1);
  const saved: string[] = [];
  const removed: string[] = [];
  const storage: Storage = {
    async capture(id) { saved.push(id); },
    async remove(copy) { removed.push(copy.id); },
    async replicate() { return ["index"]; },
    async verify(id) { assert.equal(id, saved.at(-1)); },
  };
  const open = () => automaticBackups(dir, storage, () => time);
  return { dir, service: open(), open, saved, removed, storage, advance(ms = 3600000) { time += ms; } };
}

test("off by default, persistent schedule and only registered automatic copies pruned", async t => {
  const { dir, service, open, saved, removed, advance } = setup(t);
  const manual = join(dir, "manual.backup");
  writeFileSync(manual, "mine");
  await service.tick();
  assert.deepEqual(saved, []);
  service.configure(option);
  await Promise.all([service.tick(), service.tick()]);
  await open().tick();
  assert.equal(saved.length, 1);
  advance();
  await open().tick();
  assert.deepEqual(removed, [saved[0]]);
  assert.equal(readFileSync(manual, "utf8"), "mine");
  assert.equal((await service.verify()).state, "verified");
});

test("daily only fires once after downtime", async t => {
  const { service, saved, advance } = setup(t);
  service.configure({ ...option, frequency: "daily" });
  await service.tick();
  advance();
  await service.tick();
  assert.equal(saved.length, 1);
  advance(864000000);
  await service.tick();
  assert.equal(saved.length, 2);
});

test("retry the same copy across restarts with a single notice", async t => {
  const { service, open, storage, advance, saved } = setup(t);
  service.configure({ ...option, secondCopy: true });
  storage.replicate = async () => { throw new Error("private"); };
  await service.tick();
  const notice = service.status().notice;
  assert.ok(notice, "A failed backup must leave a notice");
  assert.doesNotMatch(JSON.stringify(notice), /private/);
  service.acknowledge(notice.id);
  advance(300000);
  await open().tick();
  assert.equal(service.status().notice, undefined);
  storage.replicate = async () => ["remote"];
  advance(300000);
  await service.tick();
  assert.equal(saved.length, 1);
  assert.equal(service.status().latest?.remoteIndex, "remote");
});

test("a cleanup retry does not create another backup", async t => {
  const { service, saved, storage, advance } = setup(t);
  service.configure(option);
  await service.tick();
  advance();
  storage.remove = async () => { advance(10); throw new Error("busy"); };
  await service.tick();
  storage.remove = async () => {};
  advance(300000);
  await service.tick();
  assert.equal(saved.length, 2);
  assert.equal(service.status().count, 1);
});

test("retains newest in each UTC period and refuses invalid limits", () => {
  const copies = [3, 2, 1, 0].map(day => ({ id: String(day), at: Date.UTC(2026, 1, day) }));
  assert.deepEqual(expired(copies, { ...option, daily: 2, monthly: 2 }).map(c => c.id), ["1"]);
  assert.equal(policy({ ...option, hourly: -1 }), undefined);
  assert.equal(policy({ ...option, frequency: "weekly" }), undefined);
});

test("failure survives an unattended retry and can be acknowledged once", async t => {
  const { service, storage, advance, open } = setup(t);
  service.configure(option);
  storage.capture = async () => { throw new Error("disk full"); };
  await service.tick();
  const first = service.status().notice;
  assert.ok(first, "A failed backup must leave a notice");
  storage.capture = async () => {};
  advance(300000);
  await open().tick();
  assert.equal(service.status().notice?.id, first.id);
  assert.equal(service.status().state, "scheduled");
  service.acknowledge(first.id);
  assert.equal(open().status().notice, undefined);
});

test("capture failures report the original error on each attempt and persist only safe reasons", async t => {
  const { dir, storage } = setup(t);
  const failures: unknown[] = [];
  const disk = Object.assign(new Error("private path"), { code: "ENOSPC" });
  storage.capture = async () => { throw disk; };
  let time = 0;
  const open = () => automaticBackups(dir, storage, () => time, error => failures.push(error));
  const service = open();
  service.configure(option);
  await service.tick();
  time += 300000;
  await service.tick();
  assert.deepEqual(failures, [disk, disk]);
  assert.ok(failures.every(error => error === disk), "Every report must carry the original disk error");
  const notice = open().status().notice;
  assert.ok(notice, "A failed backup must leave a notice");
  assert.match(notice.message, /disk/i);
  assert.doesNotMatch(notice.message, /private/);
});

test("verification reports missing, unauthenticated and corrupt copies separately", async t => {
  const { dir, storage } = setup(t);
  const failures: unknown[] = [];
  const service = automaticBackups(dir, storage, Date.now, error => failures.push(error));
  service.configure(option);
  await service.tick();
  for (const [error, pattern] of [
    [Object.assign(new Error("private"), { code: "ENOENT" }), /missing/i],
    [new Error("Unsupported state or unable to authenticate data"), /key/i],
    [Object.assign(new Error("private"), { code: "SQLITE_NOTADB" }), /database/i],
  ] as const) {
    storage.verify = async () => { throw error; };
    const result = await service.verify();
    assert.equal(result.state, "invalid");
    assert.deepEqual(failures.splice(0), [error]);
    const reason = service.status().verified?.reason;
    assert.ok(reason, "A failed check must explain itself");
    assert.match(reason, pattern);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

test("another instance observes capture through cleanup, with no stale running flag", async t => {
  const { service, open, storage, advance } = setup(t);
  service.configure(option);
  await service.tick();
  advance();
  const states: string[] = [];
  storage.capture = async () => { states.push(open().status().state); };
  storage.remove = async () => { states.push(open().status().state); };
  await service.tick();
  assert.deepEqual(states, ["running", "running"]);
  assert.equal(open().status().state, "scheduled");
});
