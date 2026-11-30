import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { readJiniCoreVersion } from "./jini-core-version";
import { defineConfig } from "vitest/config";
import { parseCLI } from "vitest/node";

/** Full-suite floors cannot judge a deliberately filtered test or coverage report. O(args). */
function fullSuiteCoverageThresholds({ args }: { args: string[] }, _options = {}) {
  const { filter, options } = parseCLI(["vitest", ...args], { allowUnknownOptions: true });
  const coverage = typeof options.coverage === "object" ? options.coverage : undefined;
  const scopes = [filter.length, options.testNamePattern, options.changed, options.related,
    options.shard, options.exclude, options.project, options.dir, coverage?.include, coverage?.exclude];
  if (scopes.some(Boolean)) return undefined;
  return { statements: 98, branches: 98, functions: 98, lines: 98 };
}

/**
 * @file First-ever test harness for `apps/admin` (SPEC-005 REQ-12..17 dispatch). This app had
 * zero test infrastructure before this pass — a pre-existing gap, not introduced by this feature
 * — so this config is minimal, deliberately mirroring `vite.config.ts`'s existing alias/plugin
 * setup rather than inventing a second, divergent build configuration.
 */

/**
 * This package's own version, read at test-run time for `lib/app-version.ts`'s
 * `__TOVU_ADMIN_VERSION__` global. Mirrors `vite.config.ts`'s `adminPackageVersion` derivation
 * exactly (same `package.json` read, same field) rather than hardcoding a version string here,
 * so the two configs cannot drift apart — this was previously undefined under `vitest`, which
 * threw `ReferenceError: __TOVU_ADMIN_VERSION__ is not defined` at import time in any suite that
 * imports `App.tsx` (which imports `SettingsUi.tsx`, which imports `app-version.ts`), and had kept
 * three suites (`app-plugins-route`, `app-agent-page-identity`, `app-route-prototype-keys`) from
 * ever executing.
 */
const adminPackageVersion = (
  JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf8")) as { version: string }
).version;

/**
 * The admin dev server's own port, for `lib/admin-dev-origin.ts`'s `__TOVU_ADMIN_DEV_PORT__` global.
 * Mirrors `vite.config.ts`'s `adminDevPort` derivation exactly, for the same reason
 * `adminPackageVersion` above does: without a define here, every suite that (transitively) imports
 * `admin-dev-origin.ts` — `site-url.ts`, and therefore `api.ts` and every feature that links to the
 * public site — throws `ReferenceError: __TOVU_ADMIN_DEV_PORT__ is not defined` at import time.
 */
const adminDevPort = Number(process.env.TOVU_ADMIN_DEV_PORT ?? 5173);

export default defineConfig({
  define: {
    __TOVU_ADMIN_VERSION__: JSON.stringify(adminPackageVersion),
    __JINI_CORE_VERSION__: JSON.stringify(readJiniCoreVersion({ adminDir: __dirname })),
    __TOVU_ADMIN_DEV_PORT__: JSON.stringify(String(adminDevPort)),
  },
  plugins: [react()],
  server: {
    fs: {
      /**
       * `src/main.tsx` imports `@jini-ai/ui/remixicon.css?inline`. That package is a `file:` link
       * into the sibling Jini checkout, outside this repo, and Vite refuses `?inline`/`?raw` reads
       * outside `server.fs.allow` ("Denied ID"), so the entry module could not load under test.
       * The reviewed chart-bundle tests also import provider-plugins' built payload directly.
       * Allow exactly this repo plus those two packages' real directories.
       */
      allow: [path.resolve(__dirname, "../.."), realpathSync(path.resolve(__dirname, "node_modules/@jini-ai/ui")),
        path.dirname(createRequire(import.meta.url).resolve("@jini-ai/provider-plugins/catalog"))],
    },
  },
  resolve: {
    /**
     * One React, one react-dom, no matter who imports them.
     *
     * `@jini-ai/ui` is a `file:` dependency symlinked into the sibling Jini checkout, which has its
     * own pnpm-installed React. Without this, `ChatPane` resolves Jini's copy while `react-dom`
     * renders with this app's, and the first hook it calls throws
     * `Cannot read properties of null (reading 'useContext')` — the classic two-Reacts symptom,
     * which reads like a bug in the component rather than a resolution problem.
     *
     * It surfaced as an unhandled error rather than a failure (the render is inside React's own
     * work loop, so the test that triggered it still passed), which is why it went unnoticed: any
     * admin test that mounts `App` renders the assistant dock, and therefore `ChatPane`.
     */
    // Match production: Jini's adapter, application probes and Devtools share one context.
    // `@jini-ai/cms` too: `@tovu/publish-content-ui` (apps/website/src) resolves it from the repo-root
    // node_modules while admin's hooks resolve admin's own copy, so a `PublishPlanDriftError` thrown
    // by one copy failed the other's `instanceof` and the drift sentence became "Could not publish."
    dedupe: ["react", "react-dom", "@jini-ai/ui", "@tanstack/react-query", "@tanstack/query-core", "@jini-ai/cms"],
    alias: {
      "@": path.resolve(__dirname, "src"),
      "@tovu/headless": path.resolve(__dirname, "../website/src/contracts/headless"),
      // Like production, layout consumers resolve the public @jini-ai/cms/themes/layout entry.
      // Same again for the Publish Content dialog's shared report semantics. This is a THIRD place
      // the alias has to be declared (tsconfig `paths`, `vite.config.ts`, here) — the three configs
      // are independent, and a missing entry fails in a different way in each: a type error, a
      // build-time resolution failure, and "Failed to resolve import" with no tests run.
      "@tovu/publish-content-ui": path.resolve(__dirname, "../website/src/features/publish-content/ui/index.ts"),
      // Marker consumers import `@jini-ai/cms/widgets/markers` directly, sharing the server owner.
      // Mirrors `vite.config.ts`'s identical alias — see that file's own comment.
      "@tovu/assistant-run-events": path.resolve(__dirname, "../website/src/contracts/core/assistant-run-events.ts"),
    },
  },
  test: {
    // `formatTimestamp` renders the viewer's local wall time (D-06, 2026-10-06), so every suite
    // that asserts a rendered timestamp would otherwise pass or fail depending on the machine's
    // zone. UTC keeps those fixtures (`…Z` in, the same digits out) stable everywhere;
    // `format-timestamp.unit.test.ts` switches to America/Los_Angeles itself to prove conversion.
    env: { TZ: "UTC" },
    environment: "jsdom",
    environmentOptions: {
      // Native fetch (undici) has no concept of "the current document URL" the way a real
      // browser does, so a RELATIVE fetch() call (as every apps/admin/src/lib/api.ts call makes)
      // fails to parse under jsdom's default blank test URL. Pinning an explicit origin here is
      // the standard fix — unrelated to (and does not affect) window.location.hash-based routing,
      // which apps/admin/src/App.tsx already reads directly.
      jsdom: { url: "http://localhost:3000/" },
    },
    globals: false,
    setupFiles: ["./src/__tests__/setup.ts"],
    css: false,
    server: {
      deps: {
        /**
         * `@jini-ai/ui`'s built `InteractiveHtmlEditor.js` does `import
         * 'grapesjs/dist/css/grapes.min.css'`. Vitest externalizes node_modules packages by
         * default (skips Vite's transform, uses Node's native ESM loader for them), and Node's
         * loader has no `.css` handling, so any suite that transitively imports the html editor
         * (`PageEditor.tsx`, `PostEditor.tsx`, and anything that renders `Pages`/`Posts`) fails
         * to even load with `TypeError: Unknown file extension ".css"`. Targeting just
         * `["@jini-ai/ui", "grapesjs"]` (string or regex) was tried first and did NOT clear the
         * error even though both packages match Vitest's own `matchPattern` substring check —
         * inlining everything is the only setting that reliably routed the import through Vite's
         * transform pipeline, where `css: false` above turns the stylesheet import into a no-op
         * instead of a raw Node import.
         */
        inline: true,
      },
    },
    coverage: {
      provider: "v8",
      // Unloaded runtime files remain in the denominator; only tests and declarations are outside it.
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["**/*.{test,spec}.{ts,tsx}", "**/__tests__/**", "**/*.d.ts"],
      // AI Dev Shop's full unit-suite floor applies equally to every axis. Scoped reports still
      // measure the same sources, but cannot be compared with a floor for the whole test suite.
      thresholds: fullSuiteCoverageThresholds({ args: process.argv.slice(2) }),
      reporter: ["text", "lcov"],
      reportsDirectory: "./coverage",
      // Vitest defaults this to `false` — a coverage run with even one failing test then produces
      // ZERO artifacts (no error, no partial report), which reads as broken tooling rather than a
      // failed test. This has already cost real debugging time in this repo (see the 2026-08-15
      // coverage-and-tests-worklist). Owner-approved 2026-08-15.
      reportOnFailure: true,
    },
  },
});
