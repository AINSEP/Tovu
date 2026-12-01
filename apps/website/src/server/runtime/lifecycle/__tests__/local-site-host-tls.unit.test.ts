import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

// Certificate presence is the native boundary; the host and TLS gate both run unchanged.
const devTls = await import("../../../../platform/dev-host/dev-tls.js");
mock.module("../../../../platform/dev-host/dev-tls.js", { namedExports: { ...devTls,
  resolveDevTls: (input: Parameters<typeof devTls.resolveDevTls>[0], options: Parameters<typeof devTls.resolveDevTls>[1] = {}) =>
    devTls.resolveDevTls(input, { ...options, existsSync: () => true, readFileSync: () => Buffer.from("test-pem") }),
} });
const { warmSiteServerForHost, shutdownLocalSiteHosts } = await import("../local-site-host.js");

test("a TLS-enabled warm host returns its own HTTPS admin URL with the listener port and default port", async t => {
  const keys = ["NODE_ENV", "TOVU_ENABLE_SITE_SWITCHER", "TOVU_DEV_WARM_SITES", "TOVU_DEV_WARM_CONTROL_URL", "TOVU_DISABLE_DEV_TLS", "TOVU_DEV_SUPERVISOR_PID", "TOVU_LOCAL_SITE_LIMIT", "PORT"] as const;
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, { TOVU_ENABLE_SITE_SWITCHER: "1", TOVU_DEV_WARM_SITES: "1", PORT: "3471" });
  const root = mkdtempSync(path.join(tmpdir(), "warm-host-tls-"));
  t.after(async () => {
    try { await shutdownLocalSiteHosts({}); }
    finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
  const binding = { dir: path.join(root, "sites", "serving"), name: "serving", dirOverridden: false, switcherCompatible: true };
  const resolve = warmSiteServerForHost({ binding, workspaceId: "tls-ws" });
  assert.ok(resolve);
  assert.equal(await resolve({ name: "serving" }), "https://localhost:3471/admin/");
  delete process.env.PORT;
  assert.equal(await resolve({ name: "serving" }), "https://localhost:3000/admin/");
});
