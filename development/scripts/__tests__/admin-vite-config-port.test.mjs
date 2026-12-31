import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Imported by absolute path out of `apps/admin`'s own tree: `vite` is that package's dependency,
// not `development/`'s.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ADMIN_ROOT = path.join(REPO_ROOT, "apps/admin");
const adminPackage = JSON.parse(readFileSync(path.join(ADMIN_ROOT, "package.json"), "utf8"));
const ADMIN_VERSION = adminPackage.version;
const { resolveConfig } = await import(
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

test("the interactive dev document redirects only a top-level page on Vite's own port", async () => {
  const { runInNewContext } = await import("node:vm");
  for (const apiOrigin of ["http://localhost:3301", "https://127.0.0.1:4431"]) {
    const oldTarget = process.env.TOVU_API_URL;
    process.env.TOVU_API_URL = apiOrigin;
    try {
      const mode = / --mode (\S+)/.exec(adminPackage.scripts.dev)?.[1];
      assert.ok(mode, "the package dev command opts into the redirect");
      const config = await resolveAdminConfig({ mode, server: { port: 7852 } });
      const plugin = config.plugins.find(({ name }) => name === "tovu:redirect-direct-admin");
      assert.ok(plugin, "the interactive dev config installs a redirect on its HTML entry");
      const [script] = plugin.transformIndexHtml("", { server: { config } });
      assert.equal(script.tag, "script");
      assert.equal(script.injectTo, "head-prepend");

      for (const { port, embedded, expected } of [
        { port: 7852, embedded: false, expected: apiOrigin + "/admin/pages?tab=drafts#recent" },
        { port: 3301, embedded: false },
        { port: 5272, embedded: false },
        { port: 7852, embedded: true },
      ]) {
        const destinations = [];
        const location = new URL(`http://localhost:${port}/admin/pages?tab=drafts#recent`);
        location.replace = (url) => destinations.push(String(url));
        const window = { location };
        window.top = embedded ? {} : window;
        runInNewContext(script.children, { window, URL });
        assert.deepEqual(destinations, expected ? [expected] : []);
      }
    } finally {
      if (oldTarget === undefined) delete process.env.TOVU_API_URL;
      else process.env.TOVU_API_URL = oldTarget;
    }
  }
});

test("bare Vite keeps its HTML entry on the dev server", async () => {
  assert.equal(adminPackage.scripts["dev:proxy"], "vite");
  const config = await resolveAdminConfig({ server: { port: 7852 } });
  assert.ok(!config.plugins.some(({ name }) => name === "tovu:redirect-direct-admin"));
});
