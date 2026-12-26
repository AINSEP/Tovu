import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DAY_MS, DEFAULT_DISPOSABLE_RETENTION_DAYS } from "@tovu/contracts/disposable-retention";
import { siteStaticCopyRoot } from "#src/platform/temp/site-temp-roots";
import { disposableFilesSweep } from "./disposable-files.js";

test("automatic retention reads the latest age and removes only the site's eligible files", async t => {
  const siteDir = mkdtempSync(path.join(tmpdir(), "retention-site-"));
  t.after(() => rmSync(siteDir, { recursive: true, force: true }));
  const now = Date.now();
  const stale = new Date(now - DEFAULT_DISPOSABLE_RETENTION_DAYS * DAY_MS);
  const logs = path.join(siteDir, "ops", "logs");
  mkdirSync(logs, { recursive: true });
  const archive = path.join(logs, "server.log.1");
  const active = path.join(logs, "server.log");
  const daemon = path.join(logs, "daemon.log.1");
  for (const file of [archive, active, daemon]) {
    writeFileSync(file, "diagnostics");
    utimesSync(file, stale, stale);
  }

  const { parent, prefix } = siteStaticCopyRoot({ siteDir });
  const root = path.join(parent, prefix + randomUUID());
  mkdirSync(root);
  writeFileSync(root + ".owner", JSON.stringify({ version: 1, prefix }));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(root + ".owner", { force: true });
  });
  utimesSync(root, stale, stale);

  let days = 0;
  const sweep = disposableFilesSweep({
    siteDir, readDays: async () => days, clock: { now: () => now }, signal: new AbortController().signal,
    reportError: ({ error }) => assert.fail(error), log: () => {},
  });
  await sweep();
  days = DEFAULT_DISPOSABLE_RETENTION_DAYS + 1;
  await sweep();
  assert.equal(existsSync(archive), true);
  assert.equal(existsSync(root), true);
  days = DEFAULT_DISPOSABLE_RETENTION_DAYS;
  await sweep();
  assert.equal(existsSync(archive), false);
  assert.equal(existsSync(root), false);
  assert.equal(existsSync(active), true);
  assert.equal(existsSync(daemon), true);

  symlinkSync(daemon, archive);
  await sweep();
  assert.equal(existsSync(archive), true);
  assert.equal(existsSync(daemon), true);
});
