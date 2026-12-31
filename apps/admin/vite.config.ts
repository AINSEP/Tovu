import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { destroyClientWhenUpstreamCloses } from "./dev-proxy-upstream-close";
import { isDevTlsExplicitlyDisabled } from "./dev-tls-disable-flag";
import { adminJiniDependencyFingerprint } from "./dev-jini-deps";
import { readJiniCoreVersion } from "./jini-core-version";

// The admin SPA is served at /admin by the Tovu server in production builds.
// In dev, Vite serves it at :5173 and proxies /api to the backend.

/**
 * This package's own version, read at build time for the About tab.
 *
 * Not a server-reported version: Tovu has no `/api/*` route that exposes an
 * app/build version (the whole `api.ts` surface was checked), and adding one
 * is server-side work outside `apps/admin/**`'s scope. `lib/app-version.ts`
 * labels the resulting constant "Tovu Admin", not "Tovu", so the About panel
 * doesn't claim more precision than a bundle version actually has.
 */
const adminPackageVersion = (
  JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf8")) as { version: string }
).version;

/**
 * Dev-only: 301 a bare `/admin` to `/admin/`, which `base: "/admin/"` otherwise answers with Vite's
 * own "did you mean to visit /admin/" 404. The real server already does this — `express.static`
 * mounted at `/admin` redirects on its own — so this just stops dev diverging from production.
 */
const redirectBareAdmin: Plugin = {
  name: "tovu:redirect-bare-admin",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url !== "/admin" && !req.url?.startsWith("/admin?")) return next();
      res.writeHead(301, { Location: `/admin/${req.url.slice("/admin".length)}` });
      res.end();
    });
  },
};

const redirectDirectAdmin: Plugin = {
  name: "tovu:redirect-direct-admin",
  apply: (_config, { command, mode }) => command === "serve" && mode === "tovu-dev",
  // A localhost bind can resolve to ::1 alone. Bind IPv4 loopback so both browser names work.
  config: ({ server }) => server?.host === "localhost" ? { server: { host: "127.0.0.1" } } : undefined,
  configureServer(server) {
    const api = server.config.server.proxy?.["/api"];
    if (typeof api !== "object" || typeof api.target !== "string") return;
    const { origin } = new URL(api.target);

    // Run after Vite serves assets and rewrites SPA routes, but before it serves index.html.
    return () => server.middlewares.use((req, res, next) => {
      const { headers, originalUrl } = req;
      if (req.method !== "GET" || req.url !== "/index.html" || !originalUrl?.startsWith("/admin/") ||
          headers["sec-fetch-mode"] !== "navigate" || headers["sec-fetch-dest"] !== "document" ||
          headers["x-tovu-admin-dev-proxy"] === "1") return next();

      const address = origin + originalUrl;
      res.setHeader("Cache-Control", "no-store");
      if (headers["sec-fetch-site"] === "none" || headers["sec-fetch-site"] === undefined) {
        // An HTTP redirect keeps the browser's address-bar navigation metadata on the site request.
        res.writeHead(302, { Location: address });
        res.end();
        return;
      }

      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`This address cannot sign anyone in. Open this address in your browser:\n\n${address}\n`);
    });
  },
};

// Chrome caps a plain-HTTP origin at 6 simultaneous connections; the settings SSE feed, the
// assistant-run SSE feed, Vite's own HMR socket, and its ESM module burst all share that budget at
// :5173, so a handful of admin tabs exhausts it and every other request queues silently. HTTP/2
// (available for free once the dev server has TLS) multiplexes all of those over one connection.
// mkcert-issued certs (`mkcert -install && mkcert localhost 127.0.0.1 ::1`, output into the repo
// root's `.certs/`) give locally-trusted TLS with no browser warnings; falls back to plain
// HTTP/1.1 when a contributor hasn't generated one yet, so `npm run dev` still boots instead of
// crashing.
//
// Certs live at the REPO ROOT, not under `apps/admin/`: `apps/website/src/index.ts`'s own API
// server now gates its own TLS the same way (`platform/dev-host/dev-tls.ts`), reading this exact
// same pair, so one directory serves both dev servers instead of the API reaching across into
// `apps/admin`'s own folder. The toggle is still a single rename, just from the repo root now:
// `mv .certs .certs.disabled` to turn TLS off, `mv .certs.disabled .certs` to turn it back on.
//
// `TOVU_DISABLE_DEV_TLS` is an escape hatch beyond bare file presence: every hermetic Playwright
// `webServer` under `development/*.config.ts` that spawns `npx vite --port <port>` against THIS
// config hardcodes `http://localhost:<port>` for its own readiness probe and `baseURL` — on any
// machine that already has `.certs` (i.e. every contributor's own interactive `npm run dev`
// machine), the bare existsSync gate below would silently flip those hermetic instances to HTTPS
// too and break them. Unset for a normal `npm run dev`, so the default "cert present -> HTTPS"
// contract is unchanged for both `dev.mjs` and a standalone `npm --prefix apps/admin run dev`.
//
// Parsed via `isDevTlsExplicitlyDisabled` (see `dev-tls-disable-flag.ts`), not a bare `Boolean(...)`
// truthy check: the latter treated ANY non-empty string, including the literal `"false"` or `"0"`,
// as "disable" — inverting an operator's explicit `TOVU_DISABLE_DEV_TLS=false` "keep TLS on" intent
// (2026-09-05 audit finding). Mirrors `dev-tls.ts`'s and `dev.mjs`'s own copies of this same parse.
const certPath = path.resolve(__dirname, "../../.certs/localhost.pem");
const keyPath = path.resolve(__dirname, "../../.certs/localhost-key.pem");
const devTlsDisabled = isDevTlsExplicitlyDisabled({ raw: process.env.TOVU_DISABLE_DEV_TLS });
const httpsOptions =
  !devTlsDisabled && existsSync(certPath) && existsSync(keyPath)
    ? { cert: readFileSync(certPath), key: readFileSync(keyPath) }
    : undefined;
// Mirrors `index.ts`'s own `deriveDevScheme` — the API sibling process shares this exact gate
// (same cert pair, same disable flag), so this is also the correct default scheme for the `/api`
// proxy targets below whenever `TOVU_API_URL` is not explicitly set.
const apiScheme = httpsOptions ? "https" : "http";

/**
 * The port this dev server binds. Hoisted out of `server.port` so the `define` below and the bind
 * itself cannot disagree: `src/lib/admin-dev-origin.ts` compares `window.location.port` against this
 * value to decide whether Vite is serving the document directly or a Tovu server is proxying
 * `/admin/*` to it (`apps/desktop`'s dev-proxy path). Same expression `development/scripts/dev.mjs`
 * and `development/scripts/dev-desktop.mjs` use for their own port preflights.
 */
const adminDevPort = Number(process.env.TOVU_ADMIN_DEV_PORT ?? 5173);

/**
 * Injects `__TOVU_ADMIN_DEV_PORT__` from the port Vite is ACTUALLY going to bind, which is not
 * always `adminDevPort`: a `--port` on the CLI outranks this file, and every
 * `development/playwright.*.config.ts` starts this dev server as `npx vite --port <suite port>`
 * without ever setting `TOVU_ADMIN_DEV_PORT`. A define computed from the env var alone would tell
 * those bundles "the admin dev server is :5173" while Vite listens on, say, :7852 — so
 * `src/lib/admin-dev-origin.ts` would read every E2E page as "not the dev server" and
 * `src/lib/site-url.ts` would keep public-site links relative, where they resolve against Vite
 * (which serves no site routes) and 404. `playwright.post-editor.config.ts` and
 * `playwright.theme-liquid-preview.config.ts` set `VITE_TOVU_SITE_URL` precisely for that branch.
 *
 * A plugin `config` hook is what sees the right number: Vite merges CLI options (passed as inline
 * config) into the user config BEFORE running this hook, so `config.server.port` here is the same
 * value `resolveConfig` lands on — verified against Vite 7.3.6, which is also why this is not
 * `configResolved` (too late to add a `define`) or a `process.argv` parse (a second, drifting copy
 * of Vite's own CLI parsing).
 */
const injectAdminDevPort: Plugin = {
  name: "tovu:admin-dev-port-define",
  config: (config) => {
    const port = config.server?.port ?? adminDevPort;
    return {
      define: {
        __TOVU_ADMIN_DEV_PORT__: JSON.stringify(String(port)),
      },
      // The admin is often loaded through the API process, which would otherwise carry the HMR
      // socket too. Every API watch restart then drops that socket, and Vite's client answers a
      // dropped socket by reloading the page, losing the open chat. Connect it to Vite directly.
      server: { hmr: { host: "localhost", clientPort: port, protocol: httpsOptions ? "wss" : "ws" } },
    };
  },
};

/** The Jini checkout `@jini-ai/ui` actually links to (empty when it is not linked). */
function linkedJiniRoot(): string[] {
  const linkedUi = path.resolve(__dirname, "node_modules/@jini-ai/ui");
  return existsSync(linkedUi) ? [path.resolve(realpathSync(linkedUi), "../..")] : [];
}

const jiniDependencyFingerprint = await adminJiniDependencyFingerprint({ adminDir: __dirname });

export default defineConfig({
  base: "/admin/",
  define: {
    __TOVU_ADMIN_VERSION__: JSON.stringify(adminPackageVersion),
    __JINI_CORE_VERSION__: JSON.stringify(readJiniCoreVersion({ adminDir: __dirname })),
    // `__TOVU_ADMIN_DEV_PORT__` is NOT here: `injectAdminDevPort` supplies it from the resolved
    // `server.port`, so a CLI `--port` cannot leave the define disagreeing with the real bind.
  },
  // Vite hashes plugin names into its optimizer config hash. Installed Jini upgrades must
  // invalidate prebundles even when npm leaves the lockfile/dependency ranges unchanged.
  plugins: [{ name: `tovu:jini-deps:${jiniDependencyFingerprint}` }, injectAdminDevPort, redirectBareAdmin, redirectDirectAdmin, react()],
  // Lists the licences of every dependency the bundle inlines; the bundle itself keeps none.
  build: { license: { fileName: "third-party-licenses.md" } },
  resolve: {
    // The `@jini-ai/*` deps are `file:` links into a sibling Jini checkout, and three of them
    // (`admin`, `chat`, `ui`) carry their OWN `node_modules/react`. Without
    // dedupe the production build embeds one React module instance per copy — measured as five
    // distinct `react.transitional.element` symbol registrations in `dist/assets/index-*.js` —
    // and a component rendered by one instance calls hooks against another instance's null
    // dispatcher: `Cannot read properties of null (reading 'useState')` at first paint.
    //
    // Dev did not show this (Vite's dep pre-bundling collapses them), which is why `/admin/` at
    // :5173 works while the built bundle served at :3000/admin/ throws.
    //
    // Safe because every copy is the same version (19.2.7 across all five, verified) — dedupe
    // picks one instance rather than reconciling different Reacts.
    // The optional Jini adapter and lazy Devtools must share the same QueryClient
    // context, including when a coordinator links a locally built Jini package.
    // `@jini-ai/ui` too: the fetch-query binding is one React context, so a published
    // (non-symlinked) install with nested copies would give hooks a context no provider fills.
    // Cross-app publish bindings and Admin must share the same CMS error constructors.
    dedupe: ["@jini-ai/cms", "react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core", "@jini-ai/ui"],
    alias: {
      "@": path.resolve(__dirname, "src"),
      "@tovu/headless": path.resolve(__dirname, "../website/src/contracts/headless"),
      // `@jini-ai/cms/themes/layout` has no Node imports, so browser consumers resolve the
      // same apiVersion-aware path facts as the server through the public package entry.
      // This preserves the 2026-08-19 audit's one-resolver rule without a source alias.
      // Another instance of the same cross-runtime pattern, for the Publish Content dialog's report
      // semantics (`features/publish-content/ui/`). That folder is pure TypeScript with no React and
      // no `node:*` — enforced by its own boundary test — precisely so this alias can exist: the
      // admin SPA renders the plan/confirm/execute ceremony from the SAME rules `planner.ts` applies
      // server-side, rather than a second copy in this package that could silently drift from them.
      //
      // Paired with `apps/admin/tsconfig.json`'s `paths` + `include` entries. BOTH are required —
      // a tsconfig path satisfies the typechecker and resolves nothing at build time.
      "@tovu/publish-content-ui": path.resolve(__dirname, "../website/src/features/publish-content/ui/index.ts"),
      // Fourth instance of the same cross-runtime pattern (2026-09-23, Bug A / interactive-bugs plan
      // Slice A2): the pure marker contract now lives at `@jini-ai/cms/widgets/markers`,
      // so the admin's canvas placeholder describer can read the exact same "which key names this
      // marker type's target" rule (`embedMarkerTarget`) the server's own page-embed resolvers use,
      // instead of growing a second, drifting copy of it. Both runtimes import the Jini export
      // directly; `marker-target-parity.unit.test.ts` pins the shared target rule.
      // Fifth instance (2026-09-27, FINDING A): the daemon run-stream -> chat-event translation. The
      // API's run finalizer saves a finished turn with the SAME translation this SPA's transport
      // uses, so a turn saved by either side reads identically. Pure, type-only imports (its header).
      "@tovu/assistant-run-events": path.resolve(__dirname, "../website/src/contracts/core/assistant-run-events.ts"),
    },
  },
  server: {
    host: "localhost",
    cors: false,
    https: httpsOptions,
    // Mirrors the `TOVU_API_URL` convention just below: `development/scripts/dev.mjs` computes this
    // port for its own preflight port-collision check and now passes it here too (previously it
    // computed the value but never passed it, and this file never read it, so a second dev stack's
    // admin vite child silently ignored whatever port dev.mjs actually preflight-checked). The
    // `package.json` `dev` script deliberately does NOT hardcode `--port` any more — a CLI flag would
    // outrank this config value, defeating it.
    port: adminDevPort,
    // Without this, a collision on `adminDevPort` makes Vite silently bind the next free port — which
    // `apps/desktop/src/admin-dev-proxy.ts` never probes, so the desktop falls back to whatever
    // `apps/admin/dist` last held with no error anywhere. Failing loudly on `EADDRINUSE` is also what
    // lets `development/scripts/dev-desktop.mjs`'s reuse-or-start race resolve: the loser exits
    // immediately and re-probes instead of drifting onto a port nobody looks at. Every
    // `development/playwright.*.config.ts` already passes `--strictPort` on the CLI (which outranks
    // this file), so none of them change behavior.
    strictPort: true,
    // The `@jini-ai/*` deps are `file:` links straight into a sibling checkout (ADR-049 Decision
    // 7's temporary state, not the intended published-package boundary — see F1 in the fulldiff
    // audit). Vite resolves symlinks to their real path before checking `fs.allow`, so serving any
    // package asset a browser fetches at runtime (e.g. `RemixIcon`'s `import.meta.url`-relative
    // font/CSS) needs that real path allow-listed too, or Vite 403s it under `/@fs/`. The link's own
    // target is added as well: a checkout whose Jini sibling is not named `Jini` (an integration
    // clone) otherwise 403s the icon font and every RemixIcon renders as a blank square.
    fs: { allow: [path.resolve(__dirname, "../.."), path.resolve(__dirname, "../../../Jini"), ...linkedJiniRoot()] },
    proxy: {
      // `secure: false` on every entry below: when `apiScheme` is `https`, the target is the API's
      // own mkcert-issued cert, which is locally-trusted in the OS/browser trust store (mkcert
      // installs there) but NOT in Node's separate bundled CA list that `http-proxy` verifies
      // against — without this, every proxied request would fail
      // `UNABLE_TO_VERIFY_LEAF_SIGNATURE`/`SELF_SIGNED_CERT_IN_CHAIN` even though the same cert
      // works fine in a real browser tab. Harmless when the target is plain `http://` (unset,
      // ignored by `http-proxy` for non-TLS targets).
      //
      // `configure` on `/api` only: it carries the long-lived SSE feeds, and without it a tsx watch
      // restart of the API leaves them open forever — see `dev-proxy-upstream-close.ts`.
      "/api": {
        target: process.env.TOVU_API_URL ?? `${apiScheme}://localhost:3000`,
        changeOrigin: false,
        secure: false,
        configure: destroyClientWhenUpstreamCloses,
      },
      // `@jini-ai/chat-react`'s runtime picker requests agent icons from this root-relative path
      // (see `apps/website/src/server/runtime/composition/app.ts`'s matching route for why it can't just live under `/admin/`).
      "/agent-icons": { target: process.env.TOVU_API_URL ?? `${apiScheme}://localhost:3000`, changeOrigin: false, secure: false },
      // Assistant Image cards load imported media from the same site path as the deployed admin.
      "/m/": { target: process.env.TOVU_API_URL ?? `${apiScheme}://localhost:3000`, changeOrigin: false, secure: false },
      // `theme-static-assets.ts`'s `express.static` mount — a `static`-tier theme's own `css/`/
      // `js/`/`screenshots/` files, requested root-relative by the theme's own rendered HTML and by
      // `apps/admin/src/features/themes/Themes.tsx`'s theme-card preview thumbnail. Without this, those requests 404 against
      // Vite's own dev server (which has never heard of `/theme-assets`) instead of reaching the
      // backend that actually serves them, in production this is a non-issue since one server
      // serves both the built admin SPA and this mount.
      "/theme-preview-assets": { target: process.env.TOVU_API_URL ?? `${apiScheme}://localhost:3000`, changeOrigin: false, secure: false },
      "/theme-assets": { target: process.env.TOVU_API_URL ?? `${apiScheme}://localhost:3000`, changeOrigin: false, secure: false },
      // `apps/website/src/server/inbound/public-http/routes/ops/health.ts`'s `/readyz` — deliberately root-level and unauthenticated
      // (see that route's own doc), read by `lib/api.ts`'s `getAssistantDaemonReadyz` for the
      // "Restart assistant" admin control's live status line. Same reason `/agent-icons` above
      // needs its own proxy entry: a root-relative path that cannot live under `/admin/`, so
      // without this Vite's own dev server 404s it (`The server is configured with a public base
      // URL of /admin/ ...`) instead of reaching the backend that actually serves it. Production
      // is unaffected — one server serves both the built admin SPA and this route there.
      "/readyz": { target: process.env.TOVU_API_URL ?? `${apiScheme}://localhost:3000`, changeOrigin: false, secure: false },
      // `mcp-ui-sandbox-proxy-route.ts`'s `/mcp-ui/sandbox-proxy.html` — `AssistantDock.tsx` builds
      // its `sandboxProxyUrl` against `location.origin`, root-relative, for the same reason
      // `/agent-icons` above is: the iframe `@mcp-ui/client`'s `AppFrame` navigates to needs a URL
      // that resolves the same way no matter which page embedded the dock, so it cannot live under
      // `/admin/`. Without this entry Vite 404s it with the same "did you mean to visit
      // /admin/mcp-ui/sandbox-proxy.html instead?" base-URL error every MCP-UI surface hit before
      // this fix. Production is unaffected — one server serves both the built admin SPA and this
      // route there.
      "/mcp-ui": { target: process.env.TOVU_API_URL ?? `${apiScheme}://localhost:3000`, changeOrigin: false, secure: false },
    },
  },
});
