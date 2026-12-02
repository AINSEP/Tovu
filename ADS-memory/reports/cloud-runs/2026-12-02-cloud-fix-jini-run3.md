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
