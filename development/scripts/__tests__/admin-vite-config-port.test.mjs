import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Imported by absolute path out of `apps/admin`'s own tree: `vite` is that package's dependency,
// not `development/`'s.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ADMIN_ROOT = path.join(REPO_ROOT, "apps/admin");
const adminPackage = JSON.parse(readFileSync(path.join(ADMIN_ROOT, "package.json"), "utf8"));
const ADMIN_VERSION = adminPackage.version;
const { createServer, resolveConfig } = await import(
  path.join(ADMIN_ROOT, "node_modules/vite/dist/node/index.js")
);

/**
 * @file The contract between how this directory's Playwright configs START the admin dev server and
 * what `apps/admin/vite.config.ts` bakes into the bundle it serves.
 *
 * Every `development/playwright.*.config.ts` runs `npx vite --port <suite port>` and sets no
 * `TOVU_ADMIN_DEV_PORT`. `--port` outranks `server.port` in the config file, so a
 * `__TOVU_ADMIN_DEV_PORT__` computed from the env var alone would tell those bundles "the admin dev
 * server is :5173" while Vite listens on the suite's port. `src/lib/admin-dev-origin.ts` compares
 * that constant against `window.location.port` to decide whether Vite is serving the document
 * itself, so the mismatch silently flips `src/lib/site-url.ts` to relative public-site links — which
 * resolve against Vite, which serves no site routes, and 404. `playwright.post-editor.config.ts` and
 * `playwright.theme-liquid-preview.config.ts` set `VITE_TOVU_SITE_URL` for exactly that branch.
 *
 * `vite.config.ts`'s `tovu:admin-dev-port-define` plugin closes it by reading the RESOLVED
 * `server.port`. That relies on Vite merging inline (CLI) config into the user config before it runs
 * plugin `config` hooks — an ordering nothing else in this repo depends on, which is what this file
 * pins across a Vite upgrade.
 *
 * Run with: `node --test development/scripts/__tests__/admin-vite-config-port.test.mjs` — plain
 * `node`, deliberately NOT vitest: `apps/admin/__tests__/vite-config-dev-tls.unit.test.ts`'s header
 * records that importing `vite.config.ts` from inside this repo's own (Vite-powered) vitest run
 * crashes on colliding esbuild service instances. The root `test`/`test:ci` scripts run it with the
 * other `.test.mjs` files; it needs `apps/admin`'s dependencies installed.
 */

/** Resolves the real `apps/admin/vite.config.ts` the way `vite` itself would. No server is started. */
function resolveAdminConfig(inline = {}) {
  return resolveConfig(
    {
      configFile: path.join(ADMIN_ROOT, "vite.config.ts"),
      root: ADMIN_ROOT,
      logLevel: "silent",
      ...inline,
    },
    "serve"
  );
}

test("the injected dev port follows a CLI --port, which is how every Playwright config starts it", async () => {
  const config = await resolveAdminConfig({ server: { port: 7852, strictPort: true } });

  assert.equal(config.server.port, 7852);
  assert.equal(config.define.__TOVU_ADMIN_DEV_PORT__, JSON.stringify("7852"));
});

test("with no CLI port it is the port the config itself binds", async () => {
  const config = await resolveAdminConfig();

  assert.equal(config.define.__TOVU_ADMIN_DEV_PORT__, JSON.stringify(String(config.server.port)));
});

test("the version define survives the plugin's own define merge", async () => {
  // The plugin returns a `define` of its own; a merge that replaced the object rather than merging
  // it would drop `__TOVU_ADMIN_VERSION__` and throw `ReferenceError` in `lib/app-version.ts`.
  const config = await resolveAdminConfig();

  assert.equal(config.define.__TOVU_ADMIN_VERSION__, JSON.stringify(ADMIN_VERSION));
});

test("a build gets the define too — it is dead code there, but it must not be missing", async () => {
  const config = await resolveConfig(
    { configFile: path.join(ADMIN_ROOT, "vite.config.ts"), root: ADMIN_ROOT, logLevel: "silent" },
    "build"
  );

  assert.equal(typeof config.define.__TOVU_ADMIN_DEV_PORT__, "string");
  assert.equal(config.define.__TOVU_ADMIN_VERSION__, JSON.stringify(ADMIN_VERSION));
});

test("the real dev plugin redirects bare /admin, preserves the query, and passes other paths onward", async () => {
  const config = await resolveAdminConfig();
  const plugin = config.plugins.find((entry) => entry.name === "tovu:redirect-bare-admin");
  assert.ok(plugin);
  const registered = [];
  await plugin.configureServer({ middlewares: { use: (middleware) => registered.push(middleware) } });
  assert.equal(registered.length, 1);
  for (const [url, location] of [["/admin", "/admin/"], ["/admin?tab=posts", "/admin/?tab=posts"], ["/admin/", null], ["/administrator", null]]) {
    const trace = [];
    registered[0]({ url }, {
      writeHead: (status, headers) => trace.push({ status, headers }),
      end: () => trace.push("end"),
    }, () => trace.push("next"));
    assert.deepEqual(trace, location === null ? ["next"] : [{ status: 301, headers: { Location: location } }, "end"]);
  }
});

test("interactive Vite sends a typed document through site admission and serves proxied documents", async (t) => {
  const { tsImport } = await import("tsx/esm/api");
  const { default: express } = await import("express");
  const { applyLocalAdmission } = await tsImport("../../../apps/website/src/server/inbound/shared/local-admission.ts", import.meta.url);
  const { registerAdminStatic } = await tsImport("../../../apps/website/src/server/inbound/admin-http/admin-static.ts", import.meta.url);
  const app = express();
  const site = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => site.close(resolve)));
  await once(site, "listening");
  const api = `http://127.0.0.1:${site.address().port}`;
  const mode = / --mode (\S+)/.exec(adminPackage.scripts.dev)?.[1];
  assert.ok(mode);
  const cacheDir = mkdtempSync(path.join(tmpdir(), "tovu-vite-navigation-"));
  let vite;
  t.after(async () => {
    await vite?.close();
    rmSync(cacheDir, { recursive: true, force: true });
  });
  vite = await createServer({
    configFile: path.join(ADMIN_ROOT, "vite.config.ts"), root: ADMIN_ROOT, mode, logLevel: "silent", cacheDir,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      port: 0, host: "127.0.0.1", https: false, ws: false, watch: { persistent: false },
      proxy: { "/api": { target: api } },
    },
  });
  await vite.listen();
  const viteOrigin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const priorProxy = process.env.TOVU_ADMIN_DEV_PROXY_URL;
  process.env.TOVU_ADMIN_DEV_PROXY_URL = viteOrigin;
  try {
    applyLocalAdmission({
      app, listener: () => ({ origin: api, address: "127.0.0.1" }),
      localAccess: { owned: () => true, mode: () => "open", hasCookie: () => false },
    });
    app.get(["/api/probe", "/api/admin/v1/probe"], (_req, res) => res.send("site API"));
    registerAdminStatic({ app, distDir: "" });
  } finally {
    if (priorProxy === undefined) delete process.env.TOVU_ADMIN_DEV_PROXY_URL;
    else process.env.TOVU_ADMIN_DEV_PROXY_URL = priorProxy;
  }

  const document = {
    accept: "text/html,application/xhtml+xml,*/*;q=0.8",
    "sec-fetch-site": "none",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    "sec-fetch-user": "?1",
  };
  const request = (url, headers = document) => new Promise((resolve, reject) => {
    get(url, { headers }, async (response) => {
      try {
        const body = (await Array.fromAsync(response)).map(chunk => chunk.toString()).join("");
        resolve({ status: response.statusCode, location: response.headers.location, body });
      } catch (error) { reject(error); }
    }).on("error", reject);
  });

  const slash = await request(viteOrigin + "/admin?tab=drafts");
  assert.equal(slash.status, 301);
  assert.equal(slash.location, "/admin/?tab=drafts");

  const route = "/admin/pages?tab=drafts&sort=recent";
  const direct = await request(viteOrigin + route);
  assert.equal(direct.status, 302);
  assert.equal(direct.location, api + route);
  const admitted = await request(direct.location);
  assert.equal(admitted.status, 200, admitted.body);
  assert.match(admitted.body, /src=["']\/admin\/@vite\/client/);
  assert.equal((await request(api + route, { ...document, "sec-fetch-site": "same-origin" })).status, 200);
  assert.equal((await request(api + route, { ...document, "sec-fetch-site": "same-site" })).status, 403);

  for (const fetchSite of ["same-site", "cross-site", "same-origin"]) {
    const linked = await request(viteOrigin + route, { ...document, "sec-fetch-site": fetchSite });
    assert.equal(linked.status, 403);
    assert.equal(linked.location, undefined);
    assert.match(linked.body, /cannot sign anyone in/i);
    assert.ok(linked.body.includes(api + route));
    assert.doesNotMatch(linked.body, /<form|<script/);
  }

  const embedded = await request(viteOrigin + route, { ...document, "sec-fetch-dest": "iframe" });
  assert.equal(embedded.status, 200);
  assert.match(embedded.body, /src=["']\/admin\/@vite\/client/);
  const module = await request(viteOrigin + "/admin/@vite/client", {
    accept: "*/*", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "script",
  });
  assert.equal(module.status, 200);
  assert.match(module.body, /import /);
  assert.equal((await request(viteOrigin + "/api/probe", { "sec-fetch-site": "none" })).body, "site API");
  assert.equal((await request(api + "/api/admin/v1/probe", { "sec-fetch-site": "same-origin" })).body, "site API");
});

test("interactive Vite keeps the configured site's HTTPS origin and binds IPv4 loopback", async () => {
  const api = "https://127.0.0.1:4431";
  const config = await resolveAdminConfig({ mode: "tovu-dev", server: { proxy: { "/api": { target: api } } } });
  assert.equal(config.server.host, "127.0.0.1");
  const plugin = config.plugins.find(({ name }) => name === "tovu:redirect-direct-admin");
  assert.ok(plugin);
  const registered = [];
  plugin.configureServer({ config, middlewares: { use: middleware => registered.push(middleware) } })();
  const originalUrl = "/admin/pages?tab=drafts";
  const trace = [];
  registered[0]({
    method: "GET", url: "/index.html", originalUrl,
    headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none" },
  }, {
    setHeader: (name, value) => trace.push([name, value]),
    writeHead: (status, headers) => trace.push([status, headers.Location]),
    end: () => trace.push("end"),
  }, () => trace.push("next"));
  assert.deepEqual(trace, [["Cache-Control", "no-store"], [302, api + originalUrl], "end"]);
});

test("bare Vite keeps its HTML entry on the dev server", async () => {
  assert.equal(adminPackage.scripts["dev:proxy"], "vite");
  const config = await resolveAdminConfig({ server: { port: 7852 } });
  assert.ok(!config.plugins.some(({ name }) => name === "tovu:redirect-direct-admin"));
});
