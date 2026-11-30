import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import type { requestLoopbackHttp } from "@jini-ai/platform/net";
import { createLocalSiteProcessPort } from "../local-site-process.js";

async function retirementFixture({ t, requestHttp }: {
  t: TestContext; requestHttp: typeof requestLoopbackHttp;
}, _optional = {}) {
  const switcherBase = fs.mkdtempSync(path.join(os.tmpdir(), "site-retirement-"));
  t.after(() => fs.rmSync(switcherBase, { recursive: true, force: true }));
  const siteDir = path.join(switcherBase, "sites/slow");
  fs.mkdirSync(siteDir, { recursive: true });
  fs.writeFileSync(path.join(siteDir, "config.json"), JSON.stringify({ name: "slow" }));
  fs.writeFileSync(path.join(siteDir, ".site-meta.json"), JSON.stringify({ siteId: randomUUID(), templateId: "blank",
    templateVersion: "1", schemaTag: "test", schemaVersion: 0, createdAt: "2026-11-29" }));
  const child = Object.assign(new EventEmitter(), { pid: 4_194_401, stdout: new PassThrough(), stderr: new PassThrough() });
  const local = createLocalSiteProcessPort({ switcherBase }, {
    env: { TOVU_SITES_HOME: path.join(switcherBase, "sites"), TOVU_DISABLE_DEV_TLS: "1" },
    processOptions: { spawn: () => child as unknown as ChildProcess }, requestHttp,
  });
  t.after(async () => { child.stdout.end(); child.stderr.end(); await local.dispose?.(); });
  const launched = await local.launch({ name: "slow", port: 4805, daemonPort: 4806 });
  return { launched, errors: () => fs.readFileSync(path.join(siteDir, "ops/logs/local-site.log"), "utf8")
    .trim().split("\n").map(line => JSON.parse(line) as { level: string; message: string })
    .filter(entry => entry.level === "error").map(entry => entry.message) };
}

test("retirement rollback and explicit cancellation preserve identical redacted failure details", async t => {
  const secret = `tovu_ak_0123456789ab.${"s".repeat(32)}`;
  const failure = new Error(`socket closed for ${secret}`);
  failure.stack = `Error: socket closed for ${secret}\n    at retirement-request.ts:1:1`;
  const calls: string[] = [];
  const { launched, errors } = await retirementFixture({ t, requestHttp: async ({ method }) => {
    calls.push(method);
    if (method === "POST") throw new Error("retirement transport failed");
    throw failure;
  } });
  assert.equal(await launched.tryRetire!(), false);
  await launched.cancelRetirement!();
  assert.deepEqual(calls, ["POST", "DELETE", "DELETE"]);
  const messages = errors();
  const expected = "[local-site slow] Could not cancel site retirement: Error: socket closed for "
    + "tovu_ak_0123456789ab.[REDACTED:tovu_api_key]\n    at retirement-request.ts:1:1";
  assert.deepEqual(messages, [expected, expected]);
  assert.ok(messages.every(message => !message.includes(secret) && !message.includes("s".repeat(32))));
});

test("retirement rollback and explicit cancellation report the same refused HTTP status", async t => {
  const calls: string[] = [];
  const { launched, errors } = await retirementFixture({ t, requestHttp: async ({ method }) => {
    calls.push(method);
    if (method === "POST") throw new Error("retirement transport failed");
    return { status: 503, body: Buffer.alloc(0), contentType: undefined };
  } });
  assert.equal(await launched.tryRetire!(), false);
  await launched.cancelRetirement!();
  assert.deepEqual(calls, ["POST", "DELETE", "DELETE"]);
  assert.deepEqual(errors(), Array(2).fill("[local-site slow] Could not cancel site retirement: HTTP 503"));
});

test("successful retirement and cancellation leave no error diagnostics", async t => {
  const calls: string[] = [];
  const { launched, errors } = await retirementFixture({ t, requestHttp: async ({ method }) => {
    calls.push(method);
    return { status: 204, body: Buffer.alloc(0), contentType: undefined };
  } });
  assert.equal(await launched.tryRetire!(), true);
  await launched.cancelRetirement!();
  assert.deepEqual(calls, ["POST", "DELETE"]);
  assert.deepEqual(errors(), []);
});
