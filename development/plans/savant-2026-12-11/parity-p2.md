# Task: AI-parity gap batch parity-p2

Push branch codex/parity-p2.

## Audit rows to close

| Control (file and line) | User outcome | Matching tool or command | Context needed | Where the AI struggles |
| --- | --- | --- | --- | --- |
| A15 `features/ai-assistant/AiAssistant.tsx:668`<br>`features/ai-assistant/api/ai-assistant-api.ts:52,54` | Enable the visitor assistant or change widget settings | MISSING | Missing public assistant settings read. | The assistant settings endpoint is separate from the general settings ledger. |
| A56 `features/sites/CredentialWarnings.tsx:40,63` | Expand credential warnings and inspect affected files | MISSING | Missing warning list and per-file detail. | The warning tip disables agent handles. File visibility matters before sharing. |
| A58 `features/sites/SiteExportTab.tsx:65,66,79` | Set custom expiry, show expired exports and dismiss expiry warning | MISSING | Partial — `site_share_list`. Missing allowed durations and current filter. | The create tool lacks the custom duration variant. The filter is local. |
| A128 `panels.tsx:759` | Inspect selected agent plugin memory | MISSING | Partial — `search_agent_plugin_local`. Missing selected plugin and memory file contents. | agent_plugins_install, agent_plugins_update and agent_plugin_write_note cannot read the selected memory file. |

## Rules (same for every parity batch)
- Repo AINSEP/Tovu. Base on origin/fix/jini-0715-wiring (fetch first; your checkout may be stale). Push only your branch. No PR.
- Read first: `development/audits/2026-12-11-ai-parity.md` (the "How to read the evidence" section and your rows), `apps/website/src/assistant/admin-command-surface.ts`, `apps/website/src/assistant/frontend-control-capabilities.ts`, `apps/admin/src/lib/admin-live-content.ts` (and its contract `apps/website/src/contracts/core/tool-metadata/admin-live-content.ts`), and `development/parity/route-tool-parity.json`.
- Owner rule: the AI can do anything the user can. Each user control needs (a) a command the assistant can call, (b) a context read so the assistant knows the current target and state, and (c) the existing approval gate where the action is destructive or outward-facing. Only permanent deletes need a confirm. Don't add new gates.
- Reuse existing commands and services first. Grep for an existing mechanism before adding one. Add a parameter or variant to an existing command rather than creating a near-duplicate. No re-export shells. No vendor-specific code in core.
- Context reads must never return secrets (keys, tokens, passwords); return redacted status only. Errors must be plain words plus a redacted detail, never a bare code.
- "This one" resolution must be verified: return the active ID together with a revision or version, and have the write refuse a stale revision with a plain message.
- Parity file: for each control you close, move its IDs from `knownGaps` (your audit rows) to `uiControls` with `tool:<command>`. The per-row count ratchet must only go down. `npm run check:route-tool-parity -- --strict` must pass.
- Tests: write tests that fail without your change, then make them pass. No skips, no ignore comments, no weakened assertions, no mocking the unit under test. Run only your new or changed test files, plus `npx oxlint <changed files>`, `npm run typecheck`, `npm run typecheck:admin`, `npm run typecheck:tests` and the strict parity check.
- If a row truly needs a shared Jini change, don't fake it in Tovu. Leave that row's gap in place and explain why in the final message.
- Commit with a clear message. Final message: rows closed, commands added or extended, files changed, test counts, rows left open and why, and any bugs you found but did not fix.
