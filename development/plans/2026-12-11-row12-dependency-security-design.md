**Gemini points**

| Point | Verdict | Why |
|---|---|---|
| The live vulnerability inventory is missing | Accepted | All three npm audit requests failed with `ENOTFOUND`, the Dependabot request could not reach GitHub, and the latest branch logs contain totals only. |
| The proposed upgrades were placeholders | Accepted | Cached npm registry metadata establishes concrete published candidates for the historical ranges. The current advisory ranges and the contents of newer npm tarballs still need verification. |
| Root lint and static-analysis dependencies need their own scope and tests | Accepted | ESLint, SonarJS, `typescript-eslint`, and `ts-morph` reach affected `minimatch` copies through distinct paths. ESLint also directly depends on `cross-spawn`. |
| Add Jini user-management to `jini-5e` | Accepted | Its installed and source manifests both declare the Argon2 peer. Its source manifest also installs Argon2 for tests, which brings `cross-env → cross-spawn` into Jini’s workspace. |
| Give Argon2 an explicit fix and test | Accepted | Tovu supplies `argon2@0.44.0`, whose `cross-env` range admits a patched `cross-spawn` without changing the native hashing package. |
| Correct admin’s Express ownership | Accepted | `npm explain` shows peer-installed Express `4.22.3` through CMS and `express-rate-limit`. Site chat uses the SDK’s Express `5.2.1` resolution. |
| Patch `jsdom → ws` in admin and desktop | Rejected | Both resolve jsdom `29.1.1`, whose installed manifest uses Undici and has no `ws` dependency. Site chat has the same jsdom version. |
| Investigate removing Drizzle Kit before upgrading it | Accepted | The tracked tree has no active generator config, package script, workflow, or runtime caller. The remaining references are historical, comments, or synthetic test fixtures. |
| Correct the bump-notes citation | Accepted | The chart and lockfile notes are at `development/open-bugs.md:38–50`. |
| Correct the installed UI peer citation | Accepted | Line 358 is a dev dependency. The exact installed peer is at line 401. |
| Cite locked versions from the lockfile | Accepted | Root `package.json` records declared ranges and line 182 is the MCP SDK declaration. |
| Correct the frozen-chain citation | Accepted | The frozen-chain statement is at `schema.sqlite.ts:20`. |
| Describe the npm staging tests as synthetic | Accepted | Both fixture suites manufacture the npm tree and pin. The real `stage` command reads the installed package. |
| Fix the malformed desktop audit link | Accepted | The original link had an extra opening parenthesis. |
| Use Dependabot once as a baseline source | Accepted | GitHub scans the default branch for Dependabot alerts. Feature-branch verification uses its own lockfiles and npm audits. [GitHub documentation](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-alerts#when-dependabot-sends-alerts) |
| Verify the website-only install | Accepted | Nightly and website CI use `node development/scripts/install-without-desktop.mjs ci`. |
| Scope npm overrides and preserve the admin overrides | Accepted | Desktop shares the root lock, Express 4 and 5 coexist, and admin already has 28 override entries, including Jini and jsdom pins. |
| Refresh only the affected lockfiles | Rejected | The owner requires refreshing all three after a dependency bump. Review each diff and discard unrelated drift, including every Jini version change. |
| Verify the real bundled npm, its Node engines, and packaged output | Accepted | Staging checks the installed npm against the exact pin and scans the copied bytes. Package verification and native and bridge smoke checks cover different parts of the resulting app. |
| Include existing desktop gates, build, and typecheck, and state runner limits | Accepted | The checked-in packaging command runs the existing gates, build, staging, and smokes. Native macOS and Windows coverage requires the corresponding runners. |
| Account for Jini’s `zod-325` alias | Accepted | The Jini MCP test config deliberately substitutes the dev-only alias. It is absent from the Tovu production install. |
| Call out baseline failures | Accepted | The repo records tool-catalog drift, the `forms_set_definition_status` schema mismatch, and a stale plugin-catalog assertion. |
| Separate failing-first tests from compatibility checks and fill coverage gaps | Accepted | The journal test exercises SQLite runtime behavior, the npm fixtures exercise staging logic, and the HTTP tests cover a different path from the SDK’s stdio spawn. |

**Row 12 can proceed with targeted Tovu dependency changes on the installed Jini releases.** The last recorded full installs reported **63 findings at root, 15 in admin, and 8 in site chat**. These are overlapping install totals. The root total includes desktop. The website-only root install reported 26 in the same run. I verified that the three lockfiles and their four relevant manifests match the design base. The detailed advisory reports predate those totals, so the plan below pairs their advisory ranges with verified lockfile paths and published candidates. [Branch run](https://github.com/AINSEP/Tovu/actions/runs/48914943026), [detailed nightly audit](https://github.com/AINSEP/Tovu/actions/runs/48374387636/job/148555050922), [desktop audit](https://github.com/AINSEP/Tovu/actions/runs/48373452439/job/148551671883)

## 1. Already done

- **The Jini lockfile refresh is in place.** Chat and core resolve to `0.7.16` in all three installs. Independently versioned packages include `db`, `ui`, and `mcp` at `0.7.12`. The build uses those published interfaces. [Root lockfile](/Users/la/Programming/Tovu/package-lock.json:4300), [admin lockfile](/Users/la/Programming/Tovu/apps/admin/package-lock.json:1371), [site-chat lockfile](/Users/la/Programming/Tovu/apps/site-chat/package-lock.json:1029), [bump notes](/Users/la/Programming/Tovu/development/open-bugs.md:38)
- **The Recharts payload is re-pinned to `0.7.16`.** All eight pin tests passed, including the exact version, full manifest, and installed bytes for all 62 digests. [Chart approval](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/charts-recharts-source.ts:25), [pin tests](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/__tests__/recharts-package-pin.unit.test.ts:22)
- **The desktop and SQLite baselines are in place.** Desktop pins Electron `45.7.0`. The website driver selects `node:sqlite` when available and uses `better-sqlite3` when the builtin is absent. A failed open surfaces the error through the selected driver. [Desktop manifest](/Users/la/Programming/Tovu/apps/desktop/package.json:82), [SQLite driver](/Users/la/Programming/Tovu/apps/website/src/platform/db/kernel/drivers/sqlite-driver.ts:13)
- **Several historical paths already meet their recorded fixes.** The root lock has Handlebars `4.7.10`, Drizzle ORM `0.45.2`, LiquidJS `10.27.2`, Sharp `0.35.5`, Undici `7.30.2`, and Zod `4.6.7`. Site chat has `fast-uri@3.1.9` and `qs@6.17.1`. Nightly already audits the three lockfiles. [Root lockfile](/Users/la/Programming/Tovu/package-lock.json), [site-chat lockfile](/Users/la/Programming/Tovu/apps/site-chat/package-lock.json), [nightly audits](/Users/la/Programming/Tovu/.github/workflows/nightly.yml:79)

## 2. Gap list

| Gap | User outcome | Side and files to touch |
|---|---|---|
| **A. Compatible runtime and browser-app dependency fixes** | Website sanitization, password hashing, MCP transports, and admin and site-chat tooling retain their current behavior with patched dependency resolutions. | **Tovu.** `package.json`, `apps/admin/package.json`, and `apps/site-chat/package.json` where needed, plus the three lockfiles. |
| **B. Website build, lint, and migration tooling** | Theme builds and static analysis continue to work. Existing sites migrate with the checked-in journal, and the unused generator leaves the install. | **Tovu.** Root `package.json` and `package-lock.json`. Verify all three installs. |
| **C. Desktop packaging and bundled npm** | An eligible desktop update ships verified npm bytes and preserves native startup, bundled npm/npx, and the renderer bridge. | **Tovu.** `apps/desktop/package.json` and root `package-lock.json` for confirmed candidates. Root `package.json` only for a necessary, supported scoped resolution. |
| **D. Jini-owned dependency paths** | Jini consumers get the shared fixes, and MCP UI cards can adopt a client that resolves patched Zod. | **Jini.** The `chat`, `ui`, `mcp`, `cms`, `capability-providers`, and `user-management` manifests and `pnpm-lock.yaml`, as applicable. Tovu uptake follows a release in separate work. |

## 3. Design per gap

The versions below are **published candidates for the recorded advisory ranges**, verified against cached registry metadata and the current lockfiles. A fresh audit determines whether a newer advisory changes a target. Apply the smallest compatible resolution that clears the confirmed affected copy. Prefer a lockfile resolution when the existing parent range admits it, then a compatible parent update, then an npm parent-scoped override where necessary. [Detailed nightly audit](https://github.com/AINSEP/Tovu/actions/runs/48374387636/job/148555050922), [desktop audit](https://github.com/AINSEP/Tovu/actions/runs/48373452439/job/148551671883)

| Gap | Direct owner and affected path | Smallest change and breaking-change risk |
|---|---|---|
| A | Root **`dompurify@3.4.17`** and Jini CMS’s `dompurify@^3.4.12` share the root resolution. Root **`jsdom@25.0.1`** and Jini capability-providers both reach `ws@8.22.0` through `^8.18.0`. | Resolve DOMPurify to `3.5.0` and `ws` to `8.23.0`, the first published versions found above the recorded affected ranges. Admin DOMPurify `3.5.1` already clears the recorded range. **Low–medium** for sanitizer output and **low** for WebSocket compatibility. [Root DOMPurify](/Users/la/Programming/Tovu/package-lock.json:11075), [root ws](/Users/la/Programming/Tovu/package-lock.json:21441), [installed CMS](/Users/la/Programming/Tovu/node_modules/@jini-ai/cms/package.json:5909) |
| A | Root and desktop **`@modelcontextprotocol/sdk@1.32.2`**, Jini **`mcp`**, and desktop, admin, and site chat **`@mcp-ui/client@7.1.1`** reach the SDK’s Hono, process-launch, JSON Schema, and rate-limit trees. | Start with `@hono/node-server@2.1.6`, `hono@4.13.16`, `cross-spawn@7.1.1`, `fast-uri@3.1.9`, and `ip-address@10.7.4` on affected copies. Root’s unbundled `ip-address` and site chat’s `fast-uri` already meet these targets. The compatible root `fast-uri` refresh also covers the affected `electron-builder → app-builder-lib → ajv` edge. **Low–medium**, with HTTP and Windows stdio checks. [Root SDK lock](/Users/la/Programming/Tovu/package-lock.json:5160), [installed Jini MCP](/Users/la/Programming/Tovu/node_modules/@jini-ai/mcp/package.json:212) |
| A | Root **`argon2@0.44.0 → cross-env@10.1.0 → cross-spawn@7.0.6`**. Jini user-management consumes the same Argon2 through its host peer. ESLint and electron-builder also reach the shared root `cross-spawn`. | Resolve the compatible shared `cross-spawn` 7.x copy, starting with `7.1.1`. Keep Argon2 `0.44.0` and exercise both `npm ci` and real password hashing. **Low** for the leaf change, with native install and Windows process startup as compatibility checks. [Argon2 lock](/Users/la/Programming/Tovu/package-lock.json:9389), [Tovu identity wiring](/Users/la/Programming/Tovu/apps/website/src/features/identity/wiring.ts:261), [Jini native binding](/Users/la/Programming/Jini/packages/user-management/src/server/hasher.ts:52) |
| A | Root **Express 4.22.2** uses `qs@~6.15.1`. Admin’s peer-installed **Express 4.22.3** and **body-parser 1.20.9** both allow `qs@~6.16.0`, currently locked at `6.16.0`. Admin’s SDK Express 5 subtree and the desktop and site-chat Express 5 trees already clear the recorded range. | Resolve root Express to `4.22.3`, then resolve affected root and admin `qs` copies to at least `6.16.1` within `6.16.x`. Admin needs a leaf refresh with its existing peer layout. If an affected Express 4 edge still requires an override, npm accepts `"express@4": { "qs": "6.16.1" }` under `overrides`, with a nested `body-parser` entry only if that edge also needs it. **Low–medium** because both query strings and form bodies depend on the result. [Root Express lock](/Users/la/Programming/Tovu/package-lock.json:12515), [admin Express lock](/Users/la/Programming/Tovu/apps/admin/package-lock.json:6178), [npm overrides](https://docs.npmjs.com/cli/v11/configuring-npm/package-json#overrides) |
| A | Admin **`vitest` / `@vitest/coverage-v8` → `@vitest/mocker@4.1.11`** and **`@tanstack/react-query-devtools → @tanstack/query-devtools → solid-js → seroval@1.6.8`**. | Update the Vitest pair together to `4.1.12`. Resolve `seroval@1.6.11` within Solid’s existing `~1.6.8` range. **Low**, with mock startup, coverage, and the Vite build as guards. [Admin manifest](/Users/la/Programming/Tovu/apps/admin/package.json:85), [seroval lock](/Users/la/Programming/Tovu/apps/admin/package-lock.json:9059) |
| B | Root **`astro@7.2.10`** and **`drizzle-kit@0.30.6`**. Drizzle Kit owns the affected esbuild `0.19.12` copy and reaches `0.18.20` through `@esbuild-kit/esm-loader → @esbuild-kit/core-utils`. | Use Astro `7.4.7` as the first published candidate above the older range. Remove the root `drizzle-kit` dev dependency and prune its orphaned lockfile entries. Keep runtime Drizzle ORM and the migration SQL, snapshots, and journals in place. **Medium** for Astro’s output, **low** for generator removal. [Astro lock](/Users/la/Programming/Tovu/package-lock.json:9453), [Drizzle Kit lock](/Users/la/Programming/Tovu/package-lock.json:11128), [frozen chain](/Users/la/Programming/Tovu/apps/website/src/platform/db/schema.sqlite.ts:20) |
| B | Root **ESLint**, **SonarJS**, **`typescript-eslint → @typescript-eslint/typescript-estree`**, and **`ts-morph → @ts-morph/common`** reach `minimatch@10.2.5`. ESLint also reaches it through `@eslint/config-array`. | Published parent candidates that admit Minimatch 11 are ESLint `10.15.0`, SonarJS `4.2.3`, `typescript-eslint@8.73.0`, and `@ts-morph/common@0.29.1` within `ts-morph@28.0.0`’s existing range. Resolve each eligible edge outside the recorded range, starting at `11.0.8` or the parent’s higher minimum. Verify `@eslint/config-array` independently. **Medium**, since glob semantics can change. [Root lint config](/Users/la/Programming/Tovu/eslint.config.mjs:1), [ts-morph dependency](/Users/la/Programming/Tovu/package-lock.json:8045), [typescript-estree dependency](/Users/la/Programming/Tovu/package-lock.json:8788) |
| C | Desktop **`npm@11.20.0`** bundles `glob`, `minimatch`, `brace-expansion`, `tar`, `ip-address`, `postcss-selector-parser`, and Undici. | The recorded patched floors are `14.0.6`, `11.0.8`, `5.0.12`, `8.0.2`, `10.7.4`, `7.1.6`, and `6.29.1`, respectively. Published npm `11.21.0`–`11.21.3` still declare Glob 13, Minimatch 10, and Tar 7. There is no verified npm 11 replacement that clears the whole bundle. Keep the current pin unless inspection of a published npm 11 tarball establishes a compatible fix. **Medium–high** because npm is shipped with its own dependency bytes. [Desktop npm pin](/Users/la/Programming/Tovu/apps/desktop/package.json:89), [npm bundle lock](/Users/la/Programming/Tovu/package-lock.json:16075), [real staging](/Users/la/Programming/Tovu/apps/desktop/src/stage-payload-run.ts:409) |
| C | Desktop **`electron-builder → app-builder-lib`** and direct **`@electron/asar`** reach older `glob`, `minimatch`, and `tar` copies through the packager, asar, universal build, installer, and native rebuild paths. | The cached releases through `electron-builder@26.18.1` still carry `app-builder-lib`’s `tar@^7.5.7`, `minimatch@^10.2.5`, and exact `@electron/asar@3.4.1`. Asar `4.3.2` admits patched Glob and Minimatch for a direct consumer, but the packager’s pinned copy would remain. Treat those paths as residuals unless a compatible parent release clears the actual copy. **High** for cross-major packaging changes. [Desktop packaging manifest](/Users/la/Programming/Tovu/apps/desktop/package.json:70), [app-builder-lib lock](/Users/la/Programming/Tovu/package-lock.json:9138) |
| D | Desktop’s root-workspace graph, admin, and site chat all resolve **`@mcp-ui/client@7.1.1 → zod@3.25.76`**. Installed Jini Chat and UI both require the exact client peer. | Use the first supported client release whose resolved Zod clears the advisory, together with Jini’s compatible peer release. The recorded patched Zod version is `4.6.6`, and cached client metadata stops at `7.1.1`. **High** because the renderer uses the client’s iframe bridge and schema types. [Nested Zod](/Users/la/Programming/Tovu/package-lock.json:5129), [installed Chat peer](/Users/la/Programming/Tovu/node_modules/@jini-ai/chat/package.json:400), [installed UI peer](/Users/la/Programming/Tovu/node_modules/@jini-ai/ui/package.json:401), [Jini renderer source](/Users/la/Programming/Jini/packages/ui/src/react/mcp-ui/McpUiHost.tsx:16) |

The app continues to wire published Jini interfaces directly. Permanent deletes are the only actions that ask for confirmation. This work uses the existing npm resolution, audit, build, and test commands.

## 4. Tests

Capture the dependency assertions against the unmodified base before editing. Each failing-first assertion targets a resolved copy or a dependency that should disappear. Re-run it after the relevant batch and record any residual by advisory ID and lockfile path.

| Gap | Classification | Assertion |
|---|---|---|
| A | **failing-first** | Root DOMPurify resolves within `>=3.5.0 <4`. The baseline resolves `3.4.17`. For each additional A advisory found in the fresh audit, assert that the affected lockfile node is gone or outside its advisory range. |
| A | **regression guard** | Run SVG rendering, website and desktop MCP HTTP, the real-child federation stdio wiring test, an SDK `StdioClientTransport` start/close, and the Express query and form tests. Run the real CLI owner-password test, admin Vitest with coverage and build, and site-chat transport tests, typecheck, and build. |
| B | **failing-first** | Root’s lock contains no `node_modules/drizzle-kit` entry and neither of its old esbuild paths survives. The base has the generator and both paths. Apply the same resolved-copy check to Astro and each confirmed lint finding. |
| B | **regression guard** | Run real Astro bundler conformance, the SQLite journal suite, and ESLint/SonarJS/TypeScript-ESLint and ts-morph checks. The journal suite verifies that old databases still migrate. |
| C | **failing-first** | Inspect the npm bundle’s locked `tar` copy against `>=8.0.2`, the historical floor. The base records bundled `7.5.22`. Verify any proposed repair in the actual staged bundle too. Record a failed assertion as an open residual if the compatible release does not exist. |
| C | **regression guard** | Run the synthetic staging and package-verifier tests, real staging against the installed npm, and the existing desktop gates, build, and typecheck. Run package verification and native and bridge smokes on supported runners. Invoke both packaged CLI files with Electron’s Node runtime. |
| D | **failing-first** | Resolve Zod from `@mcp-ui/client` in all three installs and check it against the advisory. Each baseline resolves `3.25.76`. Re-run this assertion after the compatible Jini and client release. |
| D | **regression guard** | In Jini, run `McpUiHost.test.tsx`, `useMcpUiHost.test.tsx`, and `McpUiSurfaceCard.test.tsx` for the real renderer mount, bridge callbacks, and card state. Exercise the sandbox-proxy handshake and an allowed tool call in a browser on release uptake. The jsdom suites cover the mount and callbacks. |
| All | **regression guard** | Clean-install all three lockfiles, verify the website-only install, and run the existing Recharts pin and boot tests. If a reviewed payload changes in later release work, first reproduce the old pin’s failure against the replacement bytes. |

## 5. Build brief

**Repository** `AINSEP/Tovu`. **Base** `origin/fix/jini-0715-wiring`. **Branch** `codex/12-build`. Use current Node 24, npm registry installs, and Bash. Run the three tasks in order on the same branch. The build consumes the three existing Jini lockfile selections and keeps all `@jini-ai/*` versions fixed, including nested copies.

### Baseline and verification for all three tasks

Capture npm’s lockfile audits once on the base and again after each applicable batch. Run the Dependabot query once for default-branch context. A nonzero npm audit status can mean findings, so inspect the JSON for a registry error before comparing results.

```bash
r12_audit_dir="$(mktemp -d)"
r12_phase=base
for r12_install in root admin site-chat; do
  case "$r12_install" in
    root) r12_path=. ;;
    admin) r12_path=apps/admin ;;
    site-chat) r12_path=apps/site-chat ;;
  esac
  r12_status=0
  (cd "$r12_path" && npm audit --package-lock-only --json) \
    > "$r12_audit_dir/$r12_phase-$r12_install.json" || r12_status=$?
  printf '%s %s exit=%s\n' "$r12_phase" "$r12_install" "$r12_status"
done

gh api repos/AINSEP/Tovu/dependabot/alerts --paginate \
  --method GET -f state=open \
  -q '.[] | [.number,.security_advisory.ghsa_id,.security_advisory.severity,.dependency.package.name,.dependency.manifest_path,.security_vulnerability.vulnerable_version_range,.security_vulnerability.first_patched_version.identifier] | @tsv' \
  > "$r12_audit_dir/dependabot.tsv"
```

Use `npm explain <package>` and `npm --prefix apps/admin explain <package>` or `npm --prefix apps/site-chat explain <package>` on the corresponding install. Attribute advisories by ID, manifest, lockfile node, and direct parent. Count overlapping paths once when reporting distinct advisories. Record unmatched alerts and any unavailable source separately. Reconcile fresh findings against A–D before choosing resolutions.

After each dependency batch, refresh all three locks with `npm install --package-lock-only --ignore-scripts` in their own directories. Inspect the complete lockfile diffs. Discard incidental changes to unrelated nodes and all Jini version changes. Preserve existing overrides and use npm’s nested override syntax. Jini’s `pnpm.overrides` selector applies in its own workspace.

```bash
node development/scripts/install-without-desktop.mjs ci
npm ci --prefix apps/admin
npm ci --prefix apps/site-chat
npm run build --workspace packages/contracts
npm run build --workspace packages/sdk
npm run typecheck
npm run typecheck:admin

r12_root_test() {
  TSX_TSCONFIG_PATH=apps/site-chat/tsconfig.json \
    node --import tsx --import ./development/test-support/composed-bundle-env.ts \
    --experimental-test-module-mocks --test "$@"
}

r12_root_test \
  apps/website/src/server/runtime/composition/__tests__/recharts-package-pin.unit.test.ts \
  apps/website/src/server/runtime/composition/__tests__/bundled-chart-boot.integration.test.ts
```

Use plain root `npm ci` before desktop commands since the website-only install excludes desktop packages. Run `npx oxlint -c .oxlintrc.json -- <changed lintable files>` if a compatibility fix changes source or tests. For any such fix, first reproduce the behavior failure in the existing test suite. Record the starting result of the targeted checks. The repo already documents `moved-tools.golden.test.ts`, `tool-registrations.contracts.test.ts`, and the stale plugin-catalog assertion in `product-telemetry.unit.test.ts`. [Baseline notes](/Users/la/Programming/Tovu/development/open-bugs.md:24)

### Task 1. Compatible patches

Apply gap A in `package.json`, `apps/admin/package.json`, `apps/site-chat/package.json`, and the three lockfiles. Use targeted lock-only npm updates for compatible leaves. Change a manifest minimum or add a scoped override where the resolution requires it. The existing interfaces are Express 4 query and form parsing, Jini’s `Argon2PasswordHasher`, Jini federation over HTTP and stdio, and the SDK’s published `StdioClientTransport`.

```bash
r12_root_test \
  apps/website/src/features/widgets/__tests__/unit/media-html-svg.unit.test.ts \
  apps/website/src/assistant/__tests__/mcp-federation.http-adapter.test.ts \
  apps/website/src/assistant/__tests__/mcp-federation.stdio-adapter.test.ts \
  apps/website/src/assistant/__tests__/mcp-federation.bundled-toolchain-spawn.test.ts \
  apps/website/src/server/inbound/public-http/routes/site/__tests__/pages.edge-paths.route.test.ts \
  apps/website/src/server/__tests__/routes/admin-post-template-preview.test.ts \
  apps/website/src/cli/__tests__/integration/init-admin-password.integration.test.ts

node --input-type=module -e '
  import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["-e", "process.stdin.resume()"], stderr: "pipe"
  });
  try { await transport.start(); } finally { await transport.close(); }
'

npm --prefix apps/admin run test:cov -- src/lib/__tests__/assistant-transport.translate.unit.test.ts
npm --prefix apps/admin run build
npm --prefix apps/site-chat test
npm --prefix apps/site-chat run typecheck
npm --prefix apps/site-chat run build

npm ci
(cd apps/desktop && node --experimental-test-module-mocks --import ./scripts/resolve-ts-ext.ts \
  --test src/desktop-mcp-http.test.ts)
```

Run the SDK start/close and install on Windows when a Windows runner is available. The federation fixture exercises Jini’s native child-process path. The SDK command exercises the SDK path that imports `cross-spawn`.

### Task 2. Website build and lint tools

Apply gap B in root `package.json` and `package-lock.json`. Remove the `drizzle-kit` entry from `devDependencies`, refresh the lock, and inspect the old esbuild nodes. Update Astro and the confirmed lint parents from §3. Run the assertions before the corresponding edits. Use the existing theme conformance and checked-in migration journal interfaces.

```bash
r12_root_test \
  apps/website/src/features/theme/__tests__/astro-real-bundler-conformance.test.ts \
  apps/website/src/platform/db/sqlite/__tests__/database-journal-kernel.test.ts \
  development/scripts/__tests__/unit/script-inventory-characterization.unit.test.ts

./node_modules/.bin/eslint apps/website/src/platform/express/async-route.ts
node --test development/eslint-rules/__tests__/boundary-rules.test.mjs
npm run typecheck:scripts
```

The Astro test must run its real `astro build` subprocess. Check its conformance assertions against the existing fixture output. Record any lint parent that still requires an affected Minimatch major.

### Task 3. Desktop toolchain

Apply gap C in `apps/desktop/package.json` and root `package-lock.json` only for validated published candidates. Evaluate the npm tarball separately from packager changes. Use `npm view npm@<candidate> engines dependencies --json` and `npm pack npm@<candidate>` in a scratch directory, then read the bundled dependency manifests inside the tarball. Check `engines.node` against both the build runner and Electron’s `process.versions.node`. Keep the exact Electron `45.7.0` pin and the `node:sqlite` default.

Run these commands with the full root install. Real `stage` checks the exact npm pin and the copied bytes and writes `apps/desktop/staging/npm/`.

```bash
npm ci
npm run build
npm --prefix apps/admin run build
npm --prefix apps/site-chat run build
npm --workspace apps/desktop run gates
npm --workspace apps/desktop run typecheck
npm --workspace apps/desktop run build
npm --workspace apps/desktop run stage

(cd apps/desktop && node --experimental-test-module-mocks --import ./scripts/resolve-ts-ext.ts \
  --test src/stage-payload-lib.test.ts src/stage-payload-run.test.ts \
  src/verify-package-cli.test.ts src/smoke-native.test.ts src/smoke-bridge.test.ts)
```

On a native macOS runner, use the existing packaging scripts without publishing. On Windows, use `--win --x64` and the `release/win-unpacked` layout from the existing release workflow. Run each platform’s stage on that host.

```bash
cd apps/desktop
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist -- --mac --dir --publish never
node scripts/verify-package.ts
node scripts/smoke-native.ts --platform-dir release
node scripts/smoke-bridge.ts --platform-dir release
```

For the unpacked Windows variant, run `npm run dist -- --win --x64 --dir --publish never`, use `node scripts/verify-package.ts --asar release/win-unpacked/resources/app.asar`, and run the same two smoke scripts. On each native runner, invoke the packaged Tovu executable with `ELECTRON_RUN_AS_NODE=1` and `-p 'process.versions.node'`, then with `npm/bin/npm-cli.js --version` and `npm/bin/npx-cli.js --version` under the packaged Resources directory. Confirm both versions against the manifest pin. Linux Cloud can perform install, build, staging, and fixture checks. Record macOS and Windows package results as pending when those runners are unavailable. [Existing release matrix](/Users/la/Programming/Tovu/.github/workflows/desktop-release.yml:135)

Commit and push per logical unit under the standing Cloud rules. Report pushed SHAs, branch, baseline failures, platform checks, and before-and-after advisories with residual paths.

### For jini-5e

- Own **Chat/UI → `@mcp-ui/client` → Zod** in `packages/chat/package.json`, `packages/ui/package.json`, and `pnpm-lock.yaml`. When a patched upstream client exists, update both exact peer and dev declarations and run the §4 renderer and card checks. The app wires the renderer through the existing published interfaces. [Jini Chat manifest](/Users/la/Programming/Jini/packages/chat/package.json:397), [Jini UI manifest](/Users/la/Programming/Jini/packages/ui/package.json:382)
- Own Jini’s **MCP SDK, CMS sanitizer, capability-provider WebSocket, and user-management Argon2** resolutions. Refresh `pnpm-lock.yaml` and raise published dependency minimums only on edges those packages own. Exercise the MCP HTTP and stdio tests, CMS SVG sanitizer tests, WebSocket adapter tests, and user-management hashing tests. Audit `packages/mcp`’s dev-only `zod-325` alias separately and preserve the compatibility test’s purpose when deciding its disposition. Jini already resolves `qs` to `6.17.1` through its own pnpm override. [Jini MCP manifest](/Users/la/Programming/Jini/packages/mcp/package.json:214), [Jini CMS manifest](/Users/la/Programming/Jini/packages/cms/package.json:5909), [Jini WebSocket manifest](/Users/la/Programming/Jini/packages/capability-providers/package.json:95), [Jini user-management manifest](/Users/la/Programming/Jini/packages/user-management/package.json:1047)

### After Jini release

Adopt the compatible MCP UI client and matching published peers in the three install graphs. Refresh all lockfiles, run gap D’s dependency and browser checks, and review and re-pin any changed provider payload against the actual distributed bytes. This is separate from `codex/12-build`.

## 6. Open questions and risks

- **The exact current inventory remains open.** All three live npm requests returned `ENOTFOUND`, and `gh` could not connect to `api.github.com`. The branch logs establish totals, while the older nightly establishes advisory ranges. The published candidates came from cached metadata. A live snapshot is needed to account for the full current inventory and any default-branch-only Dependabot alerts.
- **The largest residuals are likely to be bundled npm, older packager paths, and the MCP UI client.** Report each unresolved advisory with its path. The historical npm audit proposed a downgrade to `9.6.2`, which changes the shipped toolchain. The compatible-release approach in §3 preserves npm 11. [Desktop audit](https://github.com/AINSEP/Tovu/actions/runs/48373452439/job/148551671883)
- **Verification in this review was read-only.** The four failing-first assertions reproduced on the base. The chart pin suite, native Argon2 round-trip, SDK stdio start/close, and ESLint checks passed. Two real-archive verifier cases were blocked by temporary-directory permissions. A fresh Gemini CLI run for the Drizzle Kit removal was also blocked by local socket permissions, so the removal decision uses the supplied review and the tracked caller search. No workspace files changed.

Second opinion: Gemini 4 Neon disagreed because the original design lacked a live advisory inventory, omitted several dependency owners and install paths, and used compatibility fixtures as evidence for dependency and packaged-byte fixes.