# parity-p2 rebase: one panel mechanism, not two

Base: origin/fix/jini-0715-wiring (it now includes parity-p1, b01ff26493). Source: origin/codex/parity-p2 (4 commits, rows A15 A56 A58 A128).

parity-p1 added a shared live-panel mechanism in `apps/admin/src/lib/admin-live-content.ts`:
- `DetailPanel` / `ActivePanel` / `AdminContentTarget`;
- `useAdminDetailPanel` in `apps/admin/src/lib/admin-detail-panel.hooks.ts`;
- `createPanelExecutor`, which offers a revision on get_page_context and re-checks binding + revision + version at the bridge commit point.

parity-p2 added a second, parallel one in the same file: `AdminLivePanel`, `AdminLivePanelContext`, `useAdminLivePanel`, and its own `createPanelExecutor` with an offered-snapshot check. It also adds a second provider in `apps/admin/src/App.tsx`. These conflict, and the duplication breaks the "one shared mechanism" rule.

Do:
1. Branch `codex/parity-p2b` from origin/fix/jini-0715-wiring. Port parity-p2's behaviour (visitor assistant settings with workspace + ledger revision guard; site_share_create destination-checked expiry; transfer credential warnings and live expiry controls; scoped plugin memory read; redaction tightening; tab schema "Never") onto p1's mechanism:
   - Extend the single target type and the single context slot (`AdminContentEditorContext`). Don't add a second context or provider.
   - Use one panel executor with one offered-revision check at the commit point. Transfer/memory become panel kinds (or a small command hook on the active target), not a separate registry.
   - Keep p2's tool registrations, schemas and tests. Adapt the tests to the merged mechanism. Don't weaken any stale/revision assertion.
2. Move A15 A56 A58 A128 gap IDs to uiControls `tool:<cmd>` in development/parity/route-tool-parity.json (p1's rows stay as they are).
3. Checks: the targeted vitest/node tests for every touched test file; `npx oxlint <changed files>`; `npm run typecheck`; `npm run typecheck:admin`; `node --import tsx development/scripts/check-route-tool-parity.ts --strict`.
4. Commit in small steps and push `codex/parity-p2b`. In the final message, list anything you could not keep from p2 and why.

Rules: no secrets in any read. Reuse existing commands. No new dependencies. No Jini changes (leave rows that need them open and say so). Plain, actionable error copy.
