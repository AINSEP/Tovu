# check-1128: verify Codex's desktop-host extraction + AG-UI adapter, fix the old reds, get desktop 0.1.33 ready (runs CJ = Jini, CT = Tovu)

Owner 11-28: Codex built both without running tests; Opus checks in the cloud, then desktop 0.1.33 ships. Two runs in parallel. Push only your own repo's branches.

## Inputs
- **Base:** `integ/merge-30-2026-11-28` in both repos. Jini ec2029ce6, Tovu ddac4a94; take the current tips.
- **Codex work, UNTESTED:** branch `codex/host-agui-1128`, based on merge-30's mid-run tips (Jini af7016430, Tovu d0af16d6b0).
  - Jini: on GitHub.
  - Tovu: a git bundle at `ADS-memory/reports/cloud-runs/briefs/host-agui-1128-tovu.bundle` on this branch, because it touches apps/desktop and the owner's local hook would run heavy gates. Fetch it with `git fetch <bundle> codex/host-agui-1128:codex/host-agui-1128`.
  - Lanes:
    - **HA-D1..D5:** the desktop-host extraction. Plan + approval are on Tovu `origin/cloud/desktop-host-extraction:ADS-memory/reports/cloud-runs/briefs/desktop-host-extraction-{plan,approval}.md`.
    - **HA-AT1..3:** the AG-UI adapter. Plan + approval are `agui-plan.md` / `agui-approval.md` on this branch.
  - Codex's per-lane notes are in `host-agui-1128-codex-notes.md` on this branch.
- **merge-30 reports:** Tovu `origin/cloud/merge-30-MJ` and `-MT` (`cloud-results/merge-30-*.md`). Their "reds" and "owner decisions" sections are your old-red list.

## Owner decisions (11-28; apply them)
1. Admin `describeApiError` redaction (f4b1a253) is correct. Update the ~30 admin tests that expect raw messages, keeping them equally strict on the fallback.
2. Members subscription/consent lost update (Q-JB03-1/2): the CAS fix wins. Apply it and update `repo.tiers-consents.sqlite.test.ts:62`.
3. Bugs needing a schema/version column (Q-JB03-3/4, Q-JB02-8): DEFER. Leave their tests red, and list them.
4. Admin `create-media-dictionary` key count: derive it from the structure, not a hard-coded 100 / 102.
5. P26 empty stream: keep rejecting with "The assistant stopped before replying. Send your message again." Update the stale chat tests (ag-ui interrupts, durable-run-subscription), per AG-UI plan lane 1 step 1.
6. Q-TB01-21: apply the Jini cms `updateMediaMetadata` `saveIfVersion` re-read fix, about 10 lines, with its Tovu test turning green.

## ROLE
You and every subagent are the AI-Dev-Shop TDD / programmer / code-review agent. Read first (AI-Dev-Shop cloned next to Tovu/Jini): `agents/tdd/skills.md`, `skills/systematic-debugging/SKILL.md`, `skills/anti-over-engineering/SKILL.md`, `skills/coding-foundations/SKILL.md`, `skills/testable-design-patterns/SKILL.md`, `skills/adversarial-test-design/references/testing-mistakes.md` lines 1-192.

## Setup
Use the merge-30 reports' Setup sections: Node 24, `chmod +x` gyp_main.py, Jini install + build, Tovu npm ci, contracts/sdk, then `link:jini`. CT builds Jini from `codex/host-agui-1128` merged into Jini's merge-30 tip, locally; never push Jini from CT. CJ pushes Jini.

## Phase 1: merge + typecheck (by 0 h 40)
1. Branch `integ/check-1128` from the merge-30 tip, then `git merge --no-ff codex/host-agui-1128`. Resolve conflicts: merge-30's later commits are tests and small fixes; keep both sides' behaviour.
2. Run the typecheck / build everywhere. CJ: `pnpm -r build`. CT: `npm run typecheck`, `typecheck:tests`, admin, desktop, and site-chat typechecks. Fix every error.
3. Push.

## Phase 2: verify Codex's two features
1. **Desktop extraction**, in the plan's step order: run each step's named tests (section C "Executor verification"), then fix reds.
   - The 7 section-E bugs: each needs its regression test green.
   - Tovu must read existing JSON chat history unchanged.
   - Step 9's opt-in stays OFF by default.
   - Desktop gates must be 6/6 (as in merge-28.md) before CT pushes apps/desktop changes.
2. **AG-UI adapter:** follow AG-UI plan section 4 "Opus verification order".
   - The goldens must stay byte-for-byte.
   - P26 keeps rejecting.
   - The legacy visitor wire stays.
3. **A red test caused by Codex:** fix the production code to match the spec / plan. Never bend an assertion.
4. **A step that can't be made correct cheaply:** revert that step cleanly (both repos if needed) and report it. A shippable desktop beats a half-moved host. If you revert the whole desktop extraction, Tovu must still build and pass gates on the old host.
5. **Over-engineering pass** on the Codex diff (anti-over-engineering skill). Report production LOC before and after. An Opus reviewer already checked the desktop half; its verdict was "reasonable, a little padding". **Apply these REQUIRED cuts**, each keeping the stated behaviour:
   1. Jini `daemon/src/http/delegated-tools.ts:478-485, 495-509, 524` (+ imports at 37, 40, 41, 43):
      - delete `DelegatedRunRefusal`, `answerRunBoundRouteError` and the `onError` port;
      - `authenticateDelegatedRun` throws `ClientFacingError({ apiError: { code: 401 → 'UNAUTHORIZED' else 'FORBIDDEN', message } })`, so core `json-route.ts:405-417` answers it and does the SEC-005 reporting;
      - update `delegated-tools-run-bearer.test.ts` for the `{error:{code,message}}` body. The 401/403 status, the pre-handler refusal and the redaction stay the same.
   2. Jini `host/store/json.ts:19-31`: replace the two one-use error classes with `new Error(<same message>)`.
   3. Jini `host/store/json.ts:8`: delete the type re-export (re-export shell); consumers import from `@jini-ai/daemon/host`.
   4. Jini `host/index.ts:28-31`: use `...launch` instead of the three conditional spreads.
   5. Jini `host/turn.ts:151, 153`: drop the two redundant `assertOpen` calls.
   6. OPTIONAL: Jini `host/ports.ts:106-114`: plain `Error` with a `name` instead of `AssistantHostError`, if no test needs `code`.
   7. Tovu `apps/desktop/src/desktop-agent-express.ts:14-19, 46-51`: delete `DesktopBridgeAddressError` and the address branch; use `(server.address() as AddressInfo).port`.
   8. Tovu `desktop-agent-express.ts:53, 56`: drop the `closing ??=` memo (host close is idempotent).
   9. Tovu `apps/desktop/src/contracts/workspace-conversations.ts:6, 20`: restore the local `WorkspaceConversationSummary` interface. The alias is a re-export shell, and it imports a Node-only Jini entry into a renderer contract.
   - Also:
     - reconcile `development/env-read-debt.json:49-66` (stale `JINI_*` keys pointing at the deleted `desktop-agent.ts`) and the stale comment at `renderer/workspace-chat-transport.ts:301`;
     - confirm `turn.ts:113` and `:160` can't flush the audit twice for one run (make `retireRun` idempotent if needed).

## Phase 3: old reds
Fix every red listed in the merge-30 reports' red sections, by owner decisions 1-6 above or as stale tests (update them just as strictly), or as code bugs (failing test first, ≤ about 40 lines). List anything left, with its reason.

## Phase 4a: Jini release readiness (CJ)
The owner approved publishing ALL `@jini-ai/*` packages after this check. The owner's session publishes; you only prepare.
- Add ONE changeset covering the daemon host, registry memory catalog, chat AG-UI adapter and server adoption. Then run `pnpm changeset version` so the fixed `@jini-ai/*` group moves to the next version (pre mode, e.g. 0.7.3-next.2 → next.3; follow `.changeset/` and `scripts/publish-all.ts`).
- Commit, then run `pnpm -r build` plus a dry run: `tsx scripts/publish-all.ts --dry-run`. It must pass. Check that the packed `@jini-ai/daemon` exports `./host` and `./host/store/json`, `@jini-ai/registry` exports `createMemoryCatalogStoreFactory`, and `@jini-ai/chat` exports `/server/ag-ui` and `/server/ag-ui/resume`.
- NO real publish, no tag, no workflow dispatch. Put the exact new version in the report's first lines.

## Phase 4: desktop 0.1.33 readiness (CT)
1. Bump `apps/desktop/package.json` (and its lockfile entry if it records the version) from 0.1.32 to **0.1.33**. Do not tag; the owner's session tags after merging to main.
2. Run the desktop gates 6/6 on the final tree.
3. If a packaged build can be produced in the sandbox, smoke it (boot, open a site, the site assistant answers with a fake provider). Otherwise say so.

## Rules (owner, always)
- Code rules: inject everything; hooks are REQUIRED props; args `(required, _optional = {})`; fn ≤ 50 lines (non-UI), complexity ≤ 10; no re-export shells. Jini stays neutral, with no 'tovu' text. Themes untouched. DO NOT TOUCH packages/commerce or PageEditorChrome.tsx.
- Never silence a check: no guard / baseline / size-exception edits except api-baseline files a plan names, no ts-ignore / expect-error, no `as any`, no skips, no coverage exclusions, never `--no-verify`.
- Secrets: run gitleaks if it is installed; otherwise review the diff by eye and say so. Never `gitleaks:allow`.
- Branches: push only `integ/check-1128` (your repo) and your report branch. Never main, release/*, tags, or publish. No RemoteTrigger. No codebase-memory tools.

## Caps (iron rule)
Opus high; **2 h 30 min wall clock**; 300k context for you; 300 tool calls; at most 4 subagents (slices: desktop Jini steps 0-6, desktop Tovu 7-9 + gates, AG-UI, old reds); any single test command at most 20 min; never whole website suites. Start with `date +%s > /tmp/run-start`. Keep dispatching while work is left. Stop at 2 h 10; report by 2 h 25.

## Report
Push to the Tovu branch `cloud/check-1128-<run>` (from this branch) with `cloud-results/check-1128-<run>.md`.
- FIRST LINE: `DONE|PARTIAL run <CJ|CT> | desktop steps green n/10 (reverted n) | AG-UI steps green n/5 | old reds fixed n left n | desktop gates PASS|FAIL | 0.1.33 READY|NOT READY`.
- Then: per step results, reverts with reasons, the owner decisions applied, reds left, LOC, the integ SHA, and exactly what the owner's session must do to release: merge `integ/check-1128` into main, then tag `desktop-v0.1.33`.
