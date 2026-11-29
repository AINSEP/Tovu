# relprep-1128: make Jini 0.7.3-next.3 publishable (run RP, Jini only)

Owner 11-28 approved:
- register the `ffmpeg-transcode` agent plugin;
- allow provider-plugins' `model-proxy-*` library modules in the packed policy, rather than moving them;
- keep hand-cut `0.7.3-next.3` (do NOT consume the 1173 changesets);
- then publish all `@jini-ai/*`.

You prepare and prove it. The owner's session tags and publishes.

## Branch
Jini `integ/check-1128` (tip 26e1c99a4b or later). Push to the same branch. Read Tovu `origin/cloud/check-1128-CJ:cloud-results/check-1128-CJ.md` (Phase 4a and "What the owner's session must do") and `origin/cloud/check-1128-CT:cloud-results/check-1128-CT.md` ("THE ONE BLOCKER").

## Do, in order (test first where behaviour changes)
1. **Tool-gaps fix:** apply Tovu `origin/cloud/check-1128-CT:cloud-results/check-1128-CT-jini-tool-gaps.patch` (daemon `core/tool-gaps.ts:248` skips `toolOrigin: 'bridge'`, plus its regression test). Run `tool-gaps.test.ts` and the host suites.
2. **Register ffmpeg-transcode:** add `'ffmpeg-transcode'` in name order to `scripts/lib/agent-plugin-packages.ts` `agentPluginPackages`.
   - Make its `packages/agent-plugins/package.json` exports, files and runtime-metadata entries satisfy the existing subpath gates (`assertAgentPluginSubpathExports`, `scripts/__tests__/agent-plugin-subpaths.test.ts`) the same way the other rows do. It has an `./ffmpeg-transcode/adapter` node export built to `dist/`; keep it.
3. **Model-proxy policy:** `scripts/check-plugin-packages.ts:69-70` treats every `packages/provider-plugins/src/*` directory as a plugin id, so `model-proxy-*` folders (library modules registered into the daemon model proxy, K06 dcfe6d018) fail the packed / plugin-release checks.
   - Make the smallest change so `model-proxy-*` directories are recognised as provider LIBRARY modules: not plugin ids, not plugin payloads. Do it in one place, used by both the packed guard and `preparePluginRelease` / `publish-pending`. Every real provider plugin stays exactly as strict.
   - Add a test proving three things: a model-proxy folder passes; a real plugin payload still fails if it is mis-packed; an unknown non-plugin folder still fails.
4. **Run the exact publish workflow gates** from `.github/workflows/publish.yml`, in order:
   - `pnpm install --frozen-lockfile`, then `pnpm -r run build`;
   - delete the source maps;
   - `pnpm guard:plugins`, then `pnpm guard:plugins:catalog`;
   - the vitest list in publish.yml;
   - `pnpm test:plugins:artifacts`, then `pnpm test:agent-plugins:content`, then `pnpm guard:plugins:packed`;
   - `pnpm exec tsx scripts/publish-pending.ts --plan`, which must show the 39 public packages at 0.7.3-next.3 (commerce stays next.2, already on npm);
   - `tsx scripts/publish-all.ts --dry-run`. A PATH shim for `npm whoami` is OK, as CJ did. It must reach "[dry-run] would have published" for every package.
5. Also run `pnpm guard`, plus the daemon, chat and registry tests touched in CJ's report. Push.

## Rules
- No real publish, no tag, no workflow dispatch, no npm login. No version change: stay at 0.7.3-next.3.
- Never `--no-verify`. No ts-ignore / `as any`. Never loosen isolation for real plugins. Do not touch `packages/commerce`.
- Anti-over-engineering skill: smallest change. Report production LOC.

## Caps
Opus high; **1 h 15 min**; 200k context; 200 tool calls; at most 2 subagents. Start with `date +%s > /tmp/run-start`. Report by 1 h 10.

## Report
Push to the Tovu branch `cloud/relprep-1128-RP` (from this branch) with `cloud-results/relprep-1128-RP.md`.
- FIRST LINE: `DONE|PARTIAL run RP | tool-gaps fix ✓/✗ | ffmpeg registered ✓/✗ | model-proxy policy ✓/✗ | publish gates n/n | dry-run all ✓/✗ | Jini SHA <sha>`.
- Then each gate's output summary, and the exact tag command for the owner. Jini main fast-forwards to the SHA; tag `release-0.7.3-next.3` on it.
