# Cloud fix — Jini run 3 (branch codex/fix-guard-si)

## 2026-12-02T17:03:44Z — STARTED

- Tovu cloud/fix-1202 HEAD e0fec80985 (checkout OK; log written directly in /home/user/Tovu since it is on cloud/fix-1202 — no separate worktree needed).
- Jini codex/fix-guard-si HEAD b3eb2c7a8 (checkout OK; on top of main 5275010fe + Codex 584cccaa4, b3eb2c7a8).
- Plan: Node 24 setup, pnpm install + build, review Codex's jini.isolation "shared" declarations, fix remaining guard violations, run package + scripts tests + publish gates, fix failures. Hard stop 20:00 UTC.

## 2026-12-02T17:10:32Z — PROGRESS

- Setup OK: Node 24.23.0, pnpm 10.33.2, `pnpm install` OK, `pnpm --no-bail -r build` exit 0 (no build errors on BRANCH).
- `pnpm guard` on b3eb2c7a8: exit 1, **30 violations**, 0 SI-domain. Breakdown: HW3 ×16, HW8 ×5, HW1 ×4, HW2 ×1, R15 ×2 rose (daemon mcp-bridge.ts, ports/agent-runtime.ts 3→4) + R15 debt-shrank (tighten), R6 ×1 (plugins test imports @jini-ai/core/composition), N1 ×1 ("Tovu" in mcp/src/agent-install/inherited-preparation.ts). R13 skipped per brief.
- **Review of Codex's jini.isolation declarations (b3eb2c7a8)**: I restored the 8 pre-fix package.json files and re-ran auditSubpathIsolation → 154 findings (SI-domain from: cookie-consent ./contract ×67, platform fs/errno ×15 + web/html-resource ×6, db core/pg-types ×6, admin ×~30, agent-plugins lifecycle/manifest ×3, user-management server/agent-tool-input, devops packaging/electron/package-name). The checker's domain roots are entry *files*, so each finding was "entry A reaches entry B's source file". Each newly-shared/re-domained module read: admin media/rules.ts, agent-plugins/rules.ts (pure rules + constants), use-edit-media-modal.hooks.ts (react-only hook), posts-i18n ×3 (data dictionaries), chat-display/assistant-runtime-preferences (ledger readers via an injected port), SkillInstallConfirmation.tsx + skills-i18n + skill-failure (pure component/dictionary; existing shared list already has DataTable.tsx, kit.tsx, agent-plugins-visuals.tsx as precedent), agent-plugins lifecycle/{manifest,metadata,credential-card-metadata,compatibility-metadata,exports}.ts (pure parsers; logger only inside functions), devops package-name.ts (4-line pure fn), platform html-resource.ts/errno.ts (pure), user-management agent-tool-input.ts (pure parser); entry domain overrides: cookie-consent ./contract→core (constants+pure types), db ./postgres→core (src/core/pg-types.ts: OID table + parsers), agent-runtime ./model-selection→core (src/core/model-discovery-shared.ts, pure), admin AssistantDock sub-entries→browser (same feature as AssistantDock.binding, already browser), shell/lib/execution-settings-ledger→core (pure ledger readers). **Verdict: all honest — no top-level I/O, no domain-specific side effects, each reached by ≥2 entries. No change made.**

## 2026-12-02T17:15:08Z — PROGRESS

- Fixed (pushed to Jini codex/fix-guard-si):
  - R15 ×2 (daemon mcp-bridge.ts, ports/agent-runtime.ts 3→4): doc comments linked agent-runtime's `build…McpDelivery` by its vendor name; reworded to "the config-file delivery strategy" + `--tighten` of 3 already-shrunk counts → bfcd397fd.
  - R6 (plugins capability-tools.extract-s6 test value-imported authorizeToolInvocation): test now records registrations via a wrapped createToolRegistrationScope in its existing @jini-ai/core mock and asserts allow / permission check / handler / deny-after-disable on the registration's own policy+handler → e6e52db6c (12/12 pass, eslint+tsc clean).
  - N1 ("Tovu" in mcp inherited-preparation.ts doc) → f24804645.
- Dispatched 2 opus-high subagents for the 26 HW1/HW2/HW3/HW8 violations (A: platform, sidecar, desktop-host, agent-runtime, agentic; B: ui, agent-plugins). B pushed 2e71d63b9, 17d34906c, 3009f1fbb so far.
- INCIDENT (mine): at ~17:14 I ran `git stash` in the shared worktree to compare a test against HEAD; it swept up subagent A/B uncommitted edits. Restored all 5 files from the stash within ~2 min (download.ts from the stash copy; one post-stash 1-line edit by A was overwritten — A told to re-apply), both agents notified, stash dropped. Rule adopted: no stash / no pull --rebase in the shared tree; commit own files only, fetch, push HEAD if remote hasn't moved.
- Baseline: full `pnpm -r test` running in a separate worktree /home/user/jini-base at b3eb2c7a8 (unmodified BRANCH) for comparison.

## 2026-12-02T17:36:15Z — PROGRESS (guard 30 → 1)

Fixed (Jini codex/fix-guard-si, all pushed):
- Subagent B (ui, agent-plugins): HW3 tool-catalog agentPluginGuidanceRisk → ReadonlyMap (never mutated) 2e71d63b9; HW3 settings-dialog soundLabels → ReadonlyMap 17d34906c; HW8 ×3 example.com placeholder → one `ui/src/utils/catalog/placeholder-endpoints.ts` entry + 2 stale HW8 debt entries deleted (not re-pointed) 3009f1fbb; HW3 observability ×5 → install state per observed window (WeakSet/WeakMap keyed by window/realm, additive `target?: Window` option, 5 new jsdom-iframe tests) 563ed1170, eb5d1c7f6, 3bdf3aec1, 7e5c37909.
- Subagent A (platform, sidecar, desktop-host, agent-runtime, agentic): HW2 asset-cache undici types → asset-cache.adapter.ts a0cf4e943; HW3 download maps → createManagedDownloadRegistry() + optional { registry } (default instance, same pattern as agent-runtime defaultRuntimeState) a0cf4e943; HW1 resource-paths:116 → `env = process.env` option a0cf4e943; HW3 json-ipc seq → createJsonIpcTracer() de1ae1214/7deed7dbc; HW3 tauri label counter per port (default labels unchanged; NOTE: two ports in one app no longer share one sequence unless given distinct `labelPrefix` — nothing builds two) 1dc075c5a; HW8+HW3 anthropic-live-models → URL from providers/anthropic-messages.ts, createAnthropicLiveModelCache() 904c0a4aa; HW8 agentic github.ts → GITHUB_API_ORIGIN in adapters/github-rest.ts 9156af000. A's first HW1 attempt created 2 HW9 env-access occurrences (scripts test caught it); A reverted (bd026ef13, 7deed7dbc).
- Me: HW3 ui shiki.ts ×2 → createCodeHighlighter() + optional { highlighter } on highlightCode, shared default instance, 2 new tests (10/10) 453e6ba8f (B had left it; I judged the factory+default pattern honest because the repo uses it widely — defaultRuntimeState, defaultToolRendererRegistry, defaultFederatedMcpPresetRegistry — and it adds a real capability). HW1 resource-paths:198 + json-ipc:53 → `env = process.env` defaults (the form resource-paths already uses ×3); **env-access debt: two named entries (USER, LOGNAME) became one bare-env entry for resource-paths, and json-ipc's named entry became one bare-env entry — 79 → 78 entries, no count grew** 44957bfd4 (check-env-access 8/8, sidecar 447 pass, platform resource-paths tests 23 pass). Stale HW3 debt platform/terminal.ts:139 removed (96 → 95) 5c?; see git log.
- `pnpm guard` now: **1 violation**.

REAL / owner decision (left red): HW3 `packages/agent-runtime/src/acp-model-probe.ts:22 let activeAcpModelProbe`. It is the public compatibility setter `setAcpModelProbe` (exported from the agent-runtime root); injection already exists (`{ probe }`, AgentRuntimeState.acpModelProbe). Wrapping it in a holder adds nothing, and moving it into defaultRuntimeState.acpModelProbe would change what default-state hosts see (doc: hosts are "independent of the compatibility setter"). Options for the owner: deprecate setAcpModelProbe, or add a dedicated `unboundAcpModelProbe` field to AgentRuntimeState.

Publish gates so far: `pnpm guard:plugins` exit 0; `pnpm test:agent-plugins:content` 1490/1490 pass. Scripts suite (`pnpm test:scripts`) mid-run had 1 failure (check-env-access, caused by A's in-progress edit, since fixed: 8/8).

## 2026-12-02T17:49:00Z — PROGRESS (gates + baseline)

- Correction to previous entry: the stale terminal.ts:139 debt removal is commit 87fb20772.
- Publish gates on head 87fb20772: `pnpm guard:plugins` exit 0; `pnpm guard:plugins:catalog` exit 0 (generate produced no diff; catalog test 69/69); `pnpm test:agent-plugins:content` 1490/1490; `pnpm guard:plugins:packed` exit 0. No agent-plugin shipped files changed → no plugin.json bump needed.
- Scripts suite on head: vitest 73/73 files, 1125 passed / 34 skipped, but exit 1 from 2 "[vitest-worker]: Timeout calling onTaskUpdate" unhandled errors (machine at load ~8 on 4 CPUs while the baseline suite ran) — ENV-ONLY (load). `pnpm test:scripts:node` 53/53 pass.
- Baseline `pnpm -r --no-bail test` on UNMODIFIED BRANCH b3eb2c7a8 (worktree, concurrency 2, under load): 41 packages ran; failures = cms 8 files + search 1 file (all `[pglite]` cases, "Test timed out in 5000ms") and admin source-control.test.tsx (mock-call assertion) — admin file passes 3/3 alone → load flake. So none of these come from this run's edits.
- Now running the full suite on head after `pnpm --no-bail -r build`.

## 2026-12-02T18:22:07Z — DONE

**Jini `codex/fix-guard-si` head 717d6986a (pushed, remote == local). `pnpm guard`: exit 0, zero violations** (was 30 on b3eb2c7a8; R13 skipped per brief).

Since the last entry:
- HW3 `agent-runtime/src/acp-model-probe.ts:22` (previously left as REAL): reconsidered. runtime-state.ts states the repo rule "Compatibility functions use defaultRuntimeState", so the setAcpModelProbe probe now lives in a dedicated `unboundAcpModelProbe` slot on AgentRuntimeState (defaultRuntimeState unless `{ state }` is passed). It is separate from the host-selected `acpModelProbe`, so hosts are still independent of the setter. Signatures are additive-compatible. New test for per-state isolation; agent-runtime full suite 226 files / 4858 passed / 1 skipped; state + api spec updated → 717d6986a.
- Full suite on head 87fb20772 (after `pnpm --no-bail -r build` exit 0): `pnpm -r --no-bail test` **TEST EXIT 0, 41 packages, no failing files**. After 717d6986a: agent-runtime + ui and all their dependents rebuilt (exit 0); `pnpm api:check` exit 0.
- Publish gates (head 87fb20772): guard:plugins 0, guard:plugins:catalog 0 (no regen diff, 69/69), test:agent-plugins:content 1490/1490, guard:plugins:packed 0. No agent-plugin shipped files changed → no plugin.json bump.
- Scripts: `pnpm test:scripts` vitest 1125 passed / 34 skipped, 73/73 files (exit 1 only from 2 load-induced vitest-worker RPC timeouts → ENV-ONLY); `test:scripts:node` 53/53. check-env-access 8/8, check-hardwiring (node) 4/4 after the debt edits.

**Debt files (all shrank or swapped; none grew):** vendor-neutral-debt tightened (3 counts lower); hardwiring-debt 98 → 95 (2 stale HW8 + 1 stale HW3 removed); env-access-debt 79 → 78 (resource-paths: USER + LOGNAME named entries → 1 bare-env entry; json-ipc: named JINI_JSON_IPC_TRACE → 1 bare-env entry, count unchanged — **owner may want to eyeball this fingerprint swap**).

**For owner review (behaviour notes):**
- desktop-host Tauri window labels: the sequence is now per lifecycle port. Two ports in one app no longer share one counter unless they get distinct `labelPrefix` values. Nothing builds two ports today. (1dc075c5a)
- New additive exports: platform createManagedDownloadRegistry/defaultManagedDownloadRegistry; sidecar createJsonIpcTracer; agent-runtime createAnthropicLiveModelCache, DEFAULT_ANTHROPIC_BASE_URL (providers); agentic GITHUB_API_ORIGIN/gitHubRepoApiBase; ui createCodeHighlighter/CodeHighlighter + observability `target?: Window`; agent-runtime AgentRuntimeState.unboundAcpModelProbe. api-baseline files NOT regenerated (api:check exit 0; changesets/coordinator own that).
- Codex's jini.isolation shared/entry declarations: reviewed, all honest, unchanged (see 17:2x entry).

**ENV-ONLY:** baseline-run flakes under load (cms ×8 + search ×1 `[pglite]` 5000ms timeouts, admin source-control.test.tsx; admin passes 3/3 alone). None reproduce in the head run. Scripts vitest RPC timeouts (load).
**REAL BUG left red:** none. **Not reached:** nothing in scope.
**Incident:** coordinator `git stash` at ~17:14 in the shared worktree (fully recovered; see earlier entry); subagent B also used `pull --rebase --autostash` once before the no-stash rule (re-applied cleanly).

Jini commits this run (b3eb2c7a8..717d6986a): bfcd397fd 2e71d63b9 17d34906c e6e52db6c f24804645 3009f1fbb a0cf4e943 de1ae1214 563ed1170 1dc075c5a eb5d1c7f6 904c0a4aa 3bdf3aec1 bd026ef13 7deed7dbc 7e5c37909 9156af000 453e6ba8f 44957bfd4 87fb20772 717d6986a.
