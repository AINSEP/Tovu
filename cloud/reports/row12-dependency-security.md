# Row 12 dependency verification

On 2026-12-12, branch `codex/12-build` reduced the three installs from **81 to 32 distinct advisories**. No new advisory IDs appeared in the final lockfiles. The comparison starts at `267cfa4745` on `origin/fix/jini-0715-wiring`. All 70 installed Jini packages and both nested js-tokens entries under Jini diagnostics match the base lockfiles.

## Lockfile audits

| Revision | Root including desktop | Admin | Site chat | Distinct GHSAs |
|---|---:|---:|---:|---:|
| Base | 103 | 47 | 11 | 81 |
| Compatible patches `97c381e89f` | 77 | 5 | 4 | 54 |
| Website and lint tools `1f6110a91d` | 61 | 5 | 4 | 49 |
| Desktop `cfdd301875` with correction `d15dca1249` | 53 | 5 | 4 | 32 |

The three install columns count affected packages from `npm audit --package-lock-only --json` on Node 24.22.1 with npm 11.9.0. The installs overlap. The last column counts each GitHub advisory ID once after checking the locked versions against the reported ranges. All three final audits reported zero critical findings. GitHub returned HTTP 403 for the default-branch Dependabot query and said alerts were disabled. Unmatched alerts could not be assessed.

## Decisions

- Existing ranges admitted the Task 1 fixes. Admin retained its overrides and the two Express majors kept their separate query parsers. Argon2 stayed at 0.44.0.
- Astro moved to 7.4.7. Removing Drizzle Kit removed its two old esbuild paths. Runtime ORM, migration files and SQLite driver selection are unchanged. All five lint and static analysis paths resolve Minimatch 11.0.10. The trial audit identified GHSA-3924-r96c-gp9w through 11.0.9. The audited release-age exceptions apply to that fix and cross-spawn 7.1.1. No repository policy setting changed.
- SVGO 4.1.0 and its css-select dependency require css-what 7. A fixed copy needs 8.1.0 or later. The exact MCP UI client and its Zod 3 dependency remain in all three installs.
- Inspection of the npm 11.21.0 through 11.21.3 archives found 11.21.2 was the earliest to clear all four available fixes. It bundles brace-expansion 5.0.12, ip-address 10.7.5, postcss-selector-parser 7.1.6 and Undici 6.29.1. All four candidates still ship Glob 13.0.6, Minimatch 10.2.5 and Tar 7.5.22. The bundled Tar assertion against 8.0.2 remains open.
- app-builder-lib 26.18.1 still specifies Tar 7, Minimatch 10 and asar 3.4.1. A direct asar 4 upgrade would leave the packager's affected copy. The correction restored app-builder-lib's supported Minimatch 10.2.5 after the desktop lockfile edit inadvertently selected 11.0.10 for that edge.

## Verification on Linux

- Root, website-only, admin and site-chat clean installs passed. Contracts, SDK, server, admin and site-chat builds passed. Root, admin, site-chat and scripts typechecks passed.
- Passed 10 Recharts checks, 113 website checks including real CLI password verification, 8 desktop MCP HTTP tests, SDK stdio start/close and 23 admin tests with coverage.
- Site chat passed 248 of 253 tests before and after. Four React and vanilla assertions expected HTTP 504 text and one expected an unreachable-site message. The same tests received generic error messages on both runs.
- The real Astro subprocess produced the expected inline CSS and both expected conformance issues. All eight SQLite journal tests passed. ESLint, the four boundary-rule tests and a ts-morph source lookup passed. The combined Task 2 suite passed 11 of 12 on both runs. The inventory test for theme listing failed to import loadTheme from theme.js.
- Desktop typecheck, build and real Linux staging passed. All 176 staging, verifier and smoke fixtures passed on both runs. Each of the 1,623 staged npm files matched its installed counterpart byte for byte. The npm engine range `^20.17.0 || >=22.9.0` admits the runner and Electron 45.7.0's Node 24.23.0. Both staged CLIs returned 11.21.2 under Electron.
- Native macOS and Windows packaging, platform staging, package verification, native and bridge smokes, and packaged CLI checks remain pending. Windows install and SDK stdio were also unavailable on Linux.
- All nine desktop gates passed under `docker-init -s -- npm --workspace apps/desktop run gates` with Tini 0.19.0. The first run without a reaper failed the two POSIX descendant cleanup tests during both tests and coverage. The two cases passed in isolation under Tini before the full rerun. No gate or threshold changed.

## Advisory inventory

Each row identifies a lockfile node and the packages that resolve it. Paths are relative to the indicated install. Root uses `package-lock.json`, admin uses `apps/admin/package-lock.json`, and site chat uses `apps/site-chat/package-lock.json`. Each lockfile sits beside its owning `package.json`. In the tables, `a → b` means `node_modules/a/node_modules/b`. A single name means a top-level entry in `node_modules`.

### Open at the final commit

| Install | Node | Direct parents | Advisory IDs |
|---|---|---|---|
| Root | `@electron/universal → minimatch` 9.0.9 | `@electron/universal` | GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 |
| Admin | `@mcp-ui/client → zod` 3.25.76 | `@mcp-ui/client` | GHSA-mrhx-c7xc-m3w5 |
| Site chat | `@mcp-ui/client → zod` 3.25.76 | `@mcp-ui/client` | GHSA-mrhx-c7xc-m3w5 |
| Root | `@mcp-ui/client → zod` 3.25.76 | `@mcp-ui/client` | GHSA-mrhx-c7xc-m3w5 |
| Root | `app-builder-lib → minimatch` 10.2.5 | `app-builder-lib` | GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 |
| Root | `css-what` 7.0.0 | `css-select`, `svgo` | GHSA-2xp8-p559-r942, GHSA-4x64-245j-54h4, GHSA-9j36-46c5-8qff |
| Root | `glob` 7.2.3 | `@electron/asar`, `rimraf` | GHSA-c6wh-w8c3-cv3g |
| Root | `npm → glob` 13.0.6 | `npm`, `npm → @npmcli/map-workspaces`, `npm → @npmcli/package-json`, `npm → cacache` | GHSA-3g3m-2fjr-6pw4, GHSA-c6wh-w8c3-cv3g, GHSA-qxr8-q827-836c |
| Root | `npm → minimatch` 10.2.5 | `npm`, `npm → @npmcli/arborist`, `npm → @npmcli/map-workspaces`, `npm → @tufjs/models`, `npm → glob`, `npm → ignore-walk`, `npm → libnpmdiff` | GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 |
| Root | `npm → tar` 7.5.22 | `npm`, `npm → libnpmdiff`, `npm → node-gyp`, `npm → pacote` | GHSA-25mm-r35j-6hgm, GHSA-343g-5v7x-x325, GHSA-3wwj-8j6r-q339, GHSA-4pf9-5fpx-xmr6, GHSA-5qxq-cgm8-6j7r, GHSA-6wwr-g865-f46r, GHSA-72fp-85cc-g945, GHSA-7c32-79xj-j3jp, GHSA-9239-v992-p74f, GHSA-98v3-7xjr-fg83, GHSA-9hmx-4f52-v64x, GHSA-ffhw-4r4q-5cwv, GHSA-gvrf-jx37-rjv5, GHSA-hqgx-p3r3-2cfg, GHSA-jmj2-9c5q-vw73, GHSA-mhqm-9wj8-w7r4, GHSA-mpg7-vg3p-wc3m, GHSA-p96f-8xj2-g85p, GHSA-ph3c-p786-j4rp, GHSA-qv2w-fc3h-pm27, GHSA-rgjp-p5j7-w36x, GHSA-wpwg-r92p-fjjh, GHSA-xm6h-2993-3ch9 |
| Root | `tar` 7.5.23 | `app-builder-lib`, `node-gyp` | GHSA-25mm-r35j-6hgm, GHSA-343g-5v7x-x325, GHSA-3wwj-8j6r-q339, GHSA-4pf9-5fpx-xmr6, GHSA-5qxq-cgm8-6j7r, GHSA-6wwr-g865-f46r, GHSA-72fp-85cc-g945, GHSA-7c32-79xj-j3jp, GHSA-9239-v992-p74f, GHSA-98v3-7xjr-fg83, GHSA-9hmx-4f52-v64x, GHSA-ffhw-4r4q-5cwv, GHSA-gvrf-jx37-rjv5, GHSA-hqgx-p3r3-2cfg, GHSA-jmj2-9c5q-vw73, GHSA-mhqm-9wj8-w7r4, GHSA-mpg7-vg3p-wc3m, GHSA-p96f-8xj2-g85p, GHSA-ph3c-p786-j4rp, GHSA-qv2w-fc3h-pm27, GHSA-rgjp-p5j7-w36x, GHSA-wpwg-r92p-fjjh, GHSA-xm6h-2993-3ch9 |

### Base nodes that changed or disappeared

The old shared Minimatch 10 node left the lint graph. The same version remains under app-builder-lib, as shown above.

| Install | Node | Direct parents | Advisory IDs |
|---|---|---|---|
| Root | `@esbuild-kit/core-utils → esbuild` 0.18.20 | `@esbuild-kit/core-utils` | GHSA-67mh-4wv8-2f99 |
| Admin | `@hono/node-server` 2.1.1 | `@modelcontextprotocol/sdk` | GHSA-jpvv-r467-5p4w, GHSA-qv5m-9pm6-hqp3, GHSA-rmxm-3fg6-px4f |
| Site chat | `@hono/node-server` 2.1.1 | `@modelcontextprotocol/sdk` | GHSA-jpvv-r467-5p4w, GHSA-qv5m-9pm6-hqp3, GHSA-rmxm-3fg6-px4f |
| Root | `@hono/node-server` 2.1.5 | `@modelcontextprotocol/sdk` | GHSA-jpvv-r467-5p4w, GHSA-qv5m-9pm6-hqp3 |
| Admin | `@vitest/mocker` 4.1.11 | `vitest` | GHSA-qxg6-89mg-rqv8, GHSA-xp26-3454-mjgp |
| Root | `astro` 7.2.10 | `root` | GHSA-98hj-9722-w3j8, GHSA-mh32-jxcr-mh9f, GHSA-mpr7-6m5w-76rw, GHSA-r3h5-4585-7x3w |
| Root | `cross-spawn` 7.0.6 | `@malept/cross-spawn-promise`, `@modelcontextprotocol/sdk`, `builder-util`, `cross-env`, `eslint` | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f |
| Admin | `cross-spawn` 7.0.6 | `@modelcontextprotocol/sdk` | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f |
| Site chat | `cross-spawn` 7.0.6 | `@modelcontextprotocol/sdk` | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f |
| Root | `dompurify` 3.4.17 | `root`, `@jini-ai/cms` | GHSA-hrxw-jjj6-2g2j, GHSA-qm7q-q8h9-jg8q |
| Root | `drizzle-kit → esbuild` 0.19.12 | `drizzle-kit` | GHSA-67mh-4wv8-2f99 |
| Root | `fast-uri` 3.1.8 | `@modelcontextprotocol/sdk → ajv`, `ajv-formats → ajv`, `app-builder-lib → ajv` | GHSA-333x-w4r6-6crp, GHSA-w74x-v6f9-j3xg, GHSA-wjr9-j795-jxcr, GHSA-xhq7-xmqj-769h |
| Admin | `fast-uri` 3.1.8 | `ajv` | GHSA-333x-w4r6-6crp, GHSA-w74x-v6f9-j3xg, GHSA-wjr9-j795-jxcr, GHSA-xhq7-xmqj-769h |
| Root | `hono` 4.13.13 | `@hono/node-server`, `@modelcontextprotocol/sdk` | GHSA-3gg2-335m-rxc6, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v, GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq |
| Site chat | `hono` 4.13.5 | `@hono/node-server`, `@modelcontextprotocol/sdk` | GHSA-3gg2-335m-rxc6, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v, GHSA-4m76-xfj5-7975, GHSA-5r4p-p66f-jhc7, GHSA-h7mg-cq63-vhpq, GHSA-hxh3-vqpv-xpqv |
| Admin | `hono` 4.13.8 | `@hono/node-server`, `@modelcontextprotocol/sdk` | GHSA-3gg2-335m-rxc6, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v, GHSA-4m76-xfj5-7975, GHSA-5r4p-p66f-jhc7, GHSA-h7mg-cq63-vhpq |
| Site chat | `ip-address` 10.7.0 | `express-rate-limit` | GHSA-h3mg-xc3c-68pw, GHSA-j6r3-76f7-8jcv, GHSA-rxp7-6hxx-x8q5 |
| Admin | `ip-address` 10.7.2 | `express-rate-limit` | GHSA-rxp7-6hxx-x8q5 |
| Root | `minimatch` 10.2.5 | `@eslint/config-array`, `@ts-morph/common`, `@typescript-eslint/typescript-estree`, `app-builder-lib`, `eslint`, `eslint-plugin-sonarjs` | GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 |
| Root | `npm → brace-expansion` 5.0.9 | `npm → minimatch` | GHSA-6j4f-fj2g-mc7p, GHSA-q2hr-2g5m-vwhr, GHSA-qhr7-859c-m2p7 |
| Root | `npm → ip-address` 10.5.0 | `npm → socks` | GHSA-2vr4-cq9g-pvrc, GHSA-h3mg-xc3c-68pw, GHSA-j6r3-76f7-8jcv, GHSA-rpw4-54j3-4h4q, GHSA-rxp7-6hxx-x8q5 |
| Root | `npm → postcss-selector-parser` 7.1.4 | `npm → @npmcli/query` | GHSA-rj75-hqrm-r3gf |
| Root | `npm → undici` 6.28.0 | `npm → node-gyp` | GHSA-2m5v-pch6-74hx, GHSA-3wwx-pv8p-q78v, GHSA-4qv8-2p9j-2685, GHSA-9fm3-97px-rjf6, GHSA-qrxm-fqhp-jwvm, GHSA-r53p-7pc4-xj5r, GHSA-rfgv-xxqx-mfg5, GHSA-xjj6-f33q-929c |
| Root | `qs` 6.15.3 | `express` | GHSA-4mjr-xmp4-gh2g, GHSA-6pq8-jhm2-2vcw, GHSA-x5fp-wj9c-mxmx |
| Admin | `qs` 6.16.0 | `body-parser`, `express` | GHSA-6pq8-jhm2-2vcw |
| Admin | `seroval` 1.6.8 | `seroval-plugins`, `solid-js` | GHSA-9wx9-5pv9-3349, GHSA-f86p-h4j2-7qgj |
| Root | `ws` 8.22.0 | `@jini-ai/capability-providers`, `jsdom` | GHSA-37g9-w4hg-h9qr |
