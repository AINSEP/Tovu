PARTIAL run RP | tool-gaps fix ✓ | ffmpeg registered ✓ | model-proxy policy ✓ | publish gates 9/10 (guard:plugins:packed ✗ on dist/xai, see proposal) | dry-run all ✓ | Jini SHA dae6e1f2b

# relprep-1128 run RP: report

Runtime about 30 min, about 75 tool calls, 0 subagents. No real publish, no tag, no workflow dispatch, no npm login, no version change (still 0.7.3-next.3). `packages/commerce` untouched.

## What blocks the release
The three items in the brief are done. A **4th packed-isolation blocker** surfaced behind them. CJ's run could not see it because the packed guard throws on the first bad path in each package.
- `@jini-ai/provider-plugins` packs `dist/xai/{routes,preset,oauth-port}.js` and `dist/xai/media/index.js`. These are xai's explicit host exports, added in 8cff6fb19 (11-25), and they were not in next.2.
- The packed policy accepts a provider `dist/` file only for an export named exactly `./<id>/port`, at depth 1.
- So the publish.yml gate `pnpm guard:plugins:packed` fails with: `unexpected packed file dist/xai/media/index.js`.
- xai is a **real plugin**, and the brief says never to loosen isolation for one. So the fix is **not** on `integ/check-1128`.
- It is on **`integ/check-1128-xai-proposal` @ 15769d16e** (one commit on top of dae6e1f2b; production change +5/−3 in `scripts/check-plugin-isolation.ts`, plus a test).
  - **The rule:** a provider `dist/<id>/…` file is accepted only in a folder that one of that provider's own non-wildcard `./<id>/<sub>` exports targets.
  - The existing otel `./port` case still passes, and so do all the existing refusals.
  - The new test failed first; it covers nested `media/`, a folder no export targets, and a deeper path.
  - With it, `guard:plugins:packed` gives rc=0 with 0 violations, `test:plugins:artifacts` passes 21/21 and the isolation suite passes 105/105.
- **Owner decision:** accept the proposal, or remove xai's dist exports.
- If the owner skips this, the `release-*` tag workflow stops at `guard:plugins:packed`. It stops before any upload, so nothing is half-published.
- `publish-all.ts` does **not** run that guard, which is why its dry-run passes on both branches.

## Jini commits (all pushed to `integ/check-1128`)
| SHA | Step |
|---|---|
| c0a9fd82b | 1. tool-gaps fix: CT's patch applied verbatim (`toolOrigin !== 'bridge'`) plus its regression test. The test fails without the fix (1 failed / 54 passed) and passes with it (55/55). |
| d6485f331 | 2. `ffmpeg-transcode` row added to `agentPluginPackages` in name order, plus the `./ffmpeg-transcode/*` export and its `universal` runtime entry. `./ffmpeg-transcode/adapter` (node, built to dist) is kept; an exact key wins over the pattern. `agent-plugin-subpaths.test.ts` was red (an unlisted plugin.json folder) and is now 3/3. |
| 4ba23d5c0 | 3. model-proxy policy. One predicate, `isProviderLibraryModule` (`/^model-proxy-…$/`), in `scripts/check-plugin-isolation.ts`, used by: (a) the packed provider guard, which accepts `dist/model-proxy-x/<file>` at depth 1 if the source exists and refuses `plugins/model-proxy-x/`; (b) the guard's plugin-id list (`check-plugin-packages.ts`); (c) the catalog generator, which replaces CJ's inline `startsWith` filter. Real provider plugins are unchanged. The new tests failed first (2 red), then pass 104/104: a model-proxy folder passes; a mis-packed real plugin (`dist/charts-echarts/…`, `dist/analytics-posthog/…`) fails; `plugins/model-proxy-openai/…` and nested model-proxy paths fail; unknown folders (`dist/not-a-module`, `dist/model-proxy-unknown`, `lib/model-proxy-openai`) fail. |
| dae6e1f2b | Catalog re-sealed: 70 entries, +ffmpeg-transcode (produced by `guard:plugins:catalog`). |

**Production LOC:** integ +21/−7 across 6 source files (tool-gaps 2/1, agent-plugins package.json 2/0, agent-plugin-packages 1/1, check-plugin-isolation 11/1, check-plugin-packages 3/2, catalog generate 2/2), plus catalog.json +17 (generated). The proposal adds +5/−3.

## publish.yml gates, in order, on integ/check-1128 dae6e1f2b
Node 22 was used locally (the workflow wants ~24; engine warning only), with npm 11.21.3, as the workflow installs npm@11.
1. `pnpm install --frozen-lockfile`: rc=0.
2. `pnpm -r run build`: rc=0.
3. `find packages/*/dist -name '*.map' -delete`: rc=0.
4. `pnpm guard:plugins`: rc=0.
5. `pnpm guard:plugins:catalog`: rc=0; catalog test 70/70.
6. The 5-file vitest list: rc=0; 215 passed, 34 skipped (skips are inside the listed files, unchanged).
7. `pnpm test:plugins:artifacts`: rc=0, 21/21.
8. `pnpm test:agent-plugins:content`: rc=0, 1490/1490.
9. `pnpm guard:plugins:packed`: **rc=1**. Message: `P1-plugin-isolation packages/provider-plugins/package.json: unexpected packed file dist/xai/media/index.js`. model-proxy and ffmpeg no longer appear. On the xai proposal branch this gate gives **rc=0**.
10. `pnpm exec tsx scripts/publish-pending.ts --plan`: rc=0. **39 of 40 pending, all at 0.7.3-next.3.** `@jini-ai/commerce@0.7.3-next.2` is `on-npm`.

**`tsx scripts/publish-all.ts --dry-run`:** rc=0.
- `npm whoami` was answered by a PATH shim; every other npm call was real.
- 40 in the closure. Commerce is skipped (already published).
- 39 ran `--- publishing` and `pnpm publish <tgz> --no-git-checks --tag next --dry-run`.
- It ended with **`[dry-run] would have published 40 package(s).`**
- Every package got "Publishing to https://registry.npmjs.org with tag next … (dry-run)".
- FYI: `@jini-ai/vibecoding` has no `publishConfig.access`, so npm printed "default access". It already exists on npm as public (next.1, next.2), so this is harmless; publish-pending passes `--access public` anyway.

## Step 5: guard and tests (integ dae6e1f2b)
- `pnpm guard`: **2 violations, both pre-existing.** Neither file changed since base 26e1c99a4.
  - `R6-internal-leak packages/plugins/src/host/__tests__/unit/capability-tools.extract-s6.unit.test.ts`: value import of `@jini-ai/core/composition` outside daemon.
  - `L7-css-tokens packages/admin/src/screens/email/email.css`: reads `--jini-theme-light-bg`. This is already on CJ's owner-check list.
- daemon `npm run test`: 278 files; 5069 passed, 1 skipped; rc=0. This covers tool-gaps, host, run-bearer, shutdown, JSON store, kernel-base and package-surface.
- chat: 358 files; 4977 passed, 1 skipped; rc=0.
- registry: 26 files; 411 passed; rc=0.
- Every scripts/catalog test that imports the edited modules: 10/11 files pass.
- The 11th, `scripts/__tests__/plugin-release-consistency.test.ts`, is **pre-existing broken**.
  - It imports `packages/agent-plugins/src/lifecycle/update-plan.js`, deleted in 738e7ac6f (before base).
  - It is not a publish.yml gate. Left alone.

## What the owner's session runs (after the xai decision)
If the xai proposal is accepted (recommended; it is the smallest rule that keeps the folder boundary):
```
cd Jini && git fetch origin
git checkout main && git merge --ff-only origin/integ/check-1128-xai-proposal   # main 2c2961d56 is an ancestor: fast-forward OK
git push origin main
git tag release-0.7.3-next.3 15769d16e && git push origin release-0.7.3-next.3
```
If xai is handled another way, land that fix on `integ/check-1128` first. Then fast-forward main to the new SHA and tag `release-0.7.3-next.3` on it.
- Tagging dae6e1f2b as it stands fails publish.yml at `guard:plugins:packed`, before any upload.
- Owner-session alternative: `tsx scripts/publish-all.ts`, logged in to npm. It passed the dry-run on dae6e1f2b, but it skips the packed guard, so the policy gap would ship unreviewed. Not recommended.
