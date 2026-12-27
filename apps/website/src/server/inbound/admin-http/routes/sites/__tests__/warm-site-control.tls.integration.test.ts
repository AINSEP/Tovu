import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

/**
 * @file The composed warm child reaches its parent dev server over HTTPS when the checkout has the dev
 * TLS pair: it must trust the checkout's own localhost certificate for that hop, and nothing else.
 * Only the checkout root is redirected (to a temp checkout holding a freshly generated `.certs` pair);
 * the whole composed app, the session gate and the relay run unchanged.
 */
const checkout = mkdtempSync(path.join(tmpdir(), "warm-site-tls-int-"));
mkdirSync(path.join(checkout, ".certs"));
const certPath = path.join(checkout, ".certs/localhost.pem");
const keyPath = path.join(checkout, ".certs/localhost-key.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
  "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", keyPath, "-out", certPath], { stdio: "ignore" });
const productRoot = await import("#src/platform/site-dir/product-root");
mock.module("#src/platform/site-dir/product-root", { namedExports: { ...productRoot, resolveCheckoutRoot: () => checkout } });
const { createApp, createRouteDeps } = await import("#src/server/runtime/composition/app");
const { loginAsOwner, startTestServer } = await import("#src/server/__tests__/helpers/http-test-server");

const KEYS = ["TOVU_DEV_WARM_SITES", "TOVU_DEV_WARM_CONTROL_URL", "TOVU_DEV_WARM_CONTROL_WORKSPACE", "TOVU_DISABLE_DEV_TLS", "TOVU_SITE_DIR"] as const;

test("a warm child relays Sites management to an HTTPS host that serves the checkout certificate", async (t) => {
  const seen: Array<string | undefined> = [];
  const host: Server = createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (req, res) => {
    seen.push(req.url);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ sites: [{ name: "host", active: true }], currentSite: { name: "host" } }));
  });
  await new Promise<void>(resolve => host.listen(0, "127.0.0.1", resolve));
  const siteDir = mkdtempSync(path.join(tmpdir(), "warm-site-tls-int-site-"));
  const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  t.after(async () => {
    for (const key of KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    await new Promise<void>(resolve => { host.closeAllConnections(); host.close(() => resolve()); });
    rmSync(siteDir, { recursive: true, force: true });
    rmSync(checkout, { recursive: true, force: true });
  });
  delete process.env.TOVU_DISABLE_DEV_TLS;
  Object.assign(process.env, { TOVU_DEV_WARM_SITES: "1", TOVU_DEV_WARM_CONTROL_WORKSPACE: "host-ws", TOVU_SITE_DIR: siteDir,
    TOVU_DEV_WARM_CONTROL_URL: `https://localhost:${(host.address() as { port: number }).port}` });
  const deps = createRouteDeps();
  const childUrl = await startTestServer(await createApp(deps), t);
  const cookie = await loginAsOwner(childUrl);

  const listing = await fetch(`${childUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/sites`, { headers: { cookie } });
  assert.equal(listing.status, 200);
  assert.deepEqual(((await listing.json()) as { sites: unknown[] }).sites, [{ name: "host", active: false }]);
  assert.deepEqual(seen, ["/api/admin/v1/workspaces/host-ws/system/sites"]);
});
