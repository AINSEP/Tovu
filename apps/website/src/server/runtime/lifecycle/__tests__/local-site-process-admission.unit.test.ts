import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import express from "express";
import { applyLocalAdmission } from "../../../inbound/shared/local-admission.js";
import { createLocalSiteProcessPort } from "../local-site-process.js";

/** @file The default readiness probe against the real admission middleware: the child accepts only
 * the spelling it advertises (`localhost`) while its socket is bound to 127.0.0.1. */
test("a child that admits only its advertised localhost spelling is reported ready", async (t) => {
  const switcherBase = fs.mkdtempSync(path.join(os.tmpdir(), "site-admission-"));
  t.after(() => fs.rmSync(switcherBase, { recursive: true, force: true }));
  const siteDir = path.join(switcherBase, "sites/second");
  fs.mkdirSync(path.join(siteDir, "ops"), { recursive: true });
  fs.writeFileSync(path.join(siteDir, "config.json"), JSON.stringify({ name: "second" }));
  fs.writeFileSync(path.join(siteDir, ".site-meta.json"), JSON.stringify({ siteId: "second-admission", templateId: "blank",
    templateVersion: "1", schemaTag: "test", schemaVersion: 0, createdAt: "2026-11-28" }));

  const previousSupervisor = process.env.TOVU_DEV_SUPERVISOR_PID;
  process.env.TOVU_DEV_SUPERVISOR_PID = String(process.pid);
  t.after(() => {
    if (previousSupervisor === undefined) delete process.env.TOVU_DEV_SUPERVISOR_PID;
    else process.env.TOVU_DEV_SUPERVISOR_PID = previousSupervisor;
  });
  const app = express();
  let origin = "";
  applyLocalAdmission({ app, listener: () => ({ address: "127.0.0.1", origin }) });
  app.get(["/readyz", "/admin/"], (_req, res) => { res.sendStatus(200); });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  origin = `http://localhost:${port}`;

  // Above Linux's largest possible pid_max, so this stand-in can never name a real process.
  const child = Object.assign(new EventEmitter(), { pid: 4_194_503, stdout: new PassThrough(), stderr: new PassThrough() });
  t.after(() => { child.stdout.end(); child.stderr.end(); });
  const local = createLocalSiteProcessPort({ switcherBase }, {
    env: { TOVU_SITES_HOME: path.join(switcherBase, "sites"), TOVU_DISABLE_DEV_TLS: "1", TOVU_ADMIN_DIST: "/prebuilt/dist" },
    processOptions: { spawn: () => child as unknown as ChildProcess },
  });
  t.after(() => local.dispose?.());

  const launched = await local.launch({ name: "second", port, daemonPort: 4902 });
  assert.equal(await launched.ready(), true);
});
