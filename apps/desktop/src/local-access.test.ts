import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalAccess } from "@tovu/contracts/local-access";
import { createDesktopLocalAccess } from "./local-access.ts";

function preferences(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tovu-access-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preferencePath = join(dir, "preferences.json");
  return {
    preferencePath,
    write: (data: string) => writeFileSync(preferencePath, data),
    read: () => JSON.parse(readFileSync(preferencePath, "utf8")),
    launch: () => createDesktopLocalAccess({ preferencePath }),
  };
}

function child() {
  let exit = () => {};
  let stops = 0;
  const server = {
    connected: () => true,
    applyLocalAccess: async (input: { localAccess: LocalAccess }) => input,
    onExit: ({ listener }: { listener: () => void }) => { exit = listener; },
    stop: async () => { stops++; },
  };
  return { server, provision: async () => {}, exit: () => exit(), stops: () => stops };
}

test("only missing or explicitly open preferences start Open, and a running instance never reloads", t => {
  const file = preferences(t);
  const live = file.launch();
  assert.equal(live.read(), "open");
  for (const bytes of ['{}', '{"localAccess":"open"}']) {
    file.write(bytes);
    assert.equal(file.launch().read(), "open");
  }
  for (const bytes of ["{", "[]", "null", "true", '{"localAccess":null}', '{"localAccess":"bad"}', '{"localAccess":"locked"}']) {
    file.write(bytes);
    assert.equal(file.launch().read(), "locked");
  }
  assert.equal(live.read(), "open");
});

test("adoption, lock and unlock serialize across partitions, provisioning before persistence and admission", async t => {
  const file = preferences(t);
  file.write('{"other":1}');
  const live = file.launch();
  const events: string[] = [];
  const adoptions = ["a", "b"].map(name => {
    const target = child();
    target.provision = async () => { assert.equal(live.read(), "open"); events.push(name); };
    target.server.applyLocalAccess = async input => {
      assert.equal(live.read(), input.localAccess);
      assert.equal(file.read().localAccess ?? "open", input.localAccess);
      events.push(name + input.localAccess);
      return input;
    };
    return live.adopt(target);
  });
  const lock = live.set({ localAccess: "locked" });
  const unlock = live.set({ localAccess: "open" });
  await Promise.all(adoptions);
  assert.deepEqual(await lock, { localAccess: "locked" });
  assert.deepEqual(await unlock, { localAccess: "open" });
  assert.deepEqual(events, ["a", "aopen", "b", "bopen", "a", "b", "alocked", "blocked", "aopen", "bopen"]);
  assert.deepEqual(file.read(), { other: 1, localAccess: "open" });
});

test("provision or save failure leaves the instance and every child in the old mode", async t => {
  const file = preferences(t);
  file.write("{}");
  const live = file.launch();
  const target = child();
  let fail = false;
  target.provision = async () => { if (fail) throw new Error("partition unavailable"); };
  target.server.applyLocalAccess = async input => { assert.equal(input.localAccess, "open"); return input; };
  await live.adopt(target);
  fail = true;
  await assert.rejects(live.set({ localAccess: "locked" }));
  assert.deepEqual(file.read(), {});
  fail = false;
  file.write("{");
  await assert.rejects(live.set({ localAccess: "locked" }));
  assert.equal(live.read(), "open");
  assert.equal(target.stops(), 0);
});

test("disconnection or missing acknowledgement requires observed exit, and a retry reconciles without saving again", async t => {
  for (const disconnect of [true, false]) {
    const file = preferences(t);
    const live = file.launch();
    const target = child();
    await live.adopt(target);
    target.server.connected = () => !disconnect;
    target.server.applyLocalAccess = async () => { throw new Error("IPC timeout"); };
    await assert.rejects(live.set({ localAccess: "locked" }), /incomplete/i);
    assert.equal(target.stops(), 1);
    assert.equal(file.launch().read(), "locked");
    file.write("{"); // another preference write would fail
    await assert.rejects(live.set({ localAccess: "locked" }), /incomplete/i);
    target.exit();
    assert.deepEqual(await live.set({ localAccess: "locked" }), { localAccess: "locked" });
  }
});

test("a stalled child can be retired after the bounded acknowledgement wait and observed shutdown", { timeout: 1000 }, async t => {
  const { preferencePath } = preferences(t);
  const live = createDesktopLocalAccess({ preferencePath }, { acknowledgementMs: 10 });
  const target = child();
  await live.adopt(target);
  target.server.applyLocalAccess = () => new Promise(() => {});
  let stopped = false;
  target.server.stop = async () => { stopped = true; target.exit(); };
  assert.deepEqual(await live.set({ localAccess: "locked" }), { localAccess: "locked" });
  assert.equal(stopped, true);
});

test("a failed switch keeps each cause and records the failed acknowledgement", async t => {
  const { preferencePath } = preferences(t);
  const records: { error: unknown; operation: string }[] = [];
  const live = createDesktopLocalAccess({ preferencePath }, { reporter: { record: ({ error, operation }) => {
    records.push({ error, operation });
    return { errorId: "ERR-0000-0000-0000-0001" };
  } } });
  const target = child();
  await live.adopt(target);
  const lost = new Error("IPC channel closed");
  const stuck = new Error("kill refused");
  target.server.applyLocalAccess = async () => { throw lost; };
  target.server.stop = async () => { throw stuck; };
  await assert.rejects(live.set({ localAccess: "locked" }), (error: Error) =>
    error.message === "Local access switch incomplete." && (error.cause as Error).cause === stuck);
  assert.deepEqual(records, [{ error: lost, operation: "desktop.local-access.acknowledge" }]);

  const refused = new Error("cookie jar unavailable");
  const newcomer = child();
  newcomer.provision = async () => { throw refused; };
  newcomer.server.stop = async () => { newcomer.exit(); };
  await assert.rejects(live.adopt(newcomer), (error: Error) =>
    error.message === "Could not provision the Desktop launch cookie." && error.cause === refused);
});
