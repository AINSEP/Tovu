import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

// Keep the real TLS gate, supplying certificate files through its existing filesystem ports.
// No TLS socket is opened: this test owns URL assembly and a tiny idle child, not HTTPS itself.
const tls = await import("../../../../platform/dev-host/dev-tls.js");
mock.module("../../../../platform/dev-host/dev-tls.js", { namedExports: { ...tls,
  resolveDevTls: (input: Parameters<typeof tls.resolveDevTls>[0], options: Parameters<typeof tls.resolveDevTls>[1] = {}) =>
    tls.resolveDevTls(input, { ...options, existsSync: () => true, readFileSync: () => Buffer.from("certificate fixture") }),
} });
const { localSiteSupervisorForHost, shutdownLocalSiteHosts, warmSiteServerForHost } = await import("../local-site-host.js");

test("a TLS warm host uses https for its own URL and its pool", async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "warm-host-tls-"));
  const previousEnv = process.env;
  process.env = { ...previousEnv, NODE_ENV: "development", TOVU_ENABLE_SITE_SWITCHER: "1", TOVU_DEV_WARM_SITES: "1",
    PORT: "3491", TOVU_SITES_HOME: path.join(root, "sites"), TOVU_ADMIN_DIST: "/prebuilt" };
  delete process.env.TOVU_DISABLE_DEV_TLS;
  delete process.env.TOVU_DEV_WARM_CONTROL_URL;
  delete process.env.TOVU_DEV_SUPERVISOR_PID;
  t.after(async () => {
    try { await shutdownLocalSiteHosts({}); }
    finally { process.env = previousEnv; rmSync(root, { recursive: true, force: true }); }
  });
  const childScript = path.join(root, "idle-child.mjs");
  writeFileSync(childScript, "setInterval(() => {}, 1000);");
  process.env.TOVU_DEV_TSX_CLI = childScript;
  const siteDir = path.join(root, "sites/alpha");
  mkdirSync(siteDir, { recursive: true });
  writeFileSync(path.join(siteDir, "config.json"), JSON.stringify({ name: "alpha" }));
  writeFileSync(path.join(siteDir, ".site-meta.json"), JSON.stringify({ siteId: "host-tls-alpha", templateId: "blank",
    templateVersion: "1", schemaTag: "test", schemaVersion: 0, createdAt: "2026-11-30" }));
  const binding = { name: "owner", dir: path.join(root, "sites/owner"), switcherCompatible: true, dirOverridden: false };
  const resolve = warmSiteServerForHost({ binding, workspaceId: "tls-workspace" });
  assert.ok(resolve, "the TLS serving host provides warm-site resolution");
  assert.equal(await resolve({ name: "owner" }), "https://localhost:3491/admin/");
  const supervisor = localSiteSupervisorForHost({ binding });
  assert.ok(supervisor, "the TLS serving host owns a local-site pool");
  const state = await supervisor.start({ name: "alpha" });
  assert.equal(state.status, "starting");
  assert.equal(state.adminUrl, `https://localhost:${state.port}/admin/`);
  assert.equal(typeof state.pid, "number");
});
