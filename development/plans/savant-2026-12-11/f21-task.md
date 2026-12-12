# Task #21 (owner IRON rule 2026-12-02): can Tovu's AI do everything a user can, and what would it struggle with?

READ-ONLY AUDIT, then gate. Repo: AINSEP/Tovu, branch fix/jini-0715-wiring. Push your result to branch `codex/ai-parity-21`.

Rule: every user-facing control (admin app apps/admin, site chat apps/site-chat, desktop apps/desktop) maps to a registry command or tool that reaches the same outcome, PLUS the read/context tools the AI needs to use it (IDs, positions, current page/selection, current values). "Chatless" is allowed only for human-only acts (signing, passwords/OTPs, OS permission grants), each with a written reason.

Existing mechanism: `check:route-tool-parity` (routes -> tools). Search for existing registries/gates first (grep "route-tool-parity", "commandSurface", "registerTool", "chatless") and EXTEND them; do not build a parallel system.

Deliverables:
1. `development/audits/2026-12-11-ai-parity.md`: a table per surface: control (file:line) | user outcome | matching tool/command (or MISSING) | context tools the AI needs (present/missing) | struggle notes. End with a ranked gap list (top 20) with an effort estimate each.
2. Extend the existing parity gate to cover controls: a manifest of controls with category `tool:<name>` | `chatless:<reason>` and a check that fails on a control with neither. Seed the manifest from the audit. Gaps that are real today go in an explicit `knownGaps` list with the audit row reference, so the gate is green now and blocks NEW gaps. Do not fake mappings.
3. Append every real bug you find to development/open-bugs.md under "2026-12-11 AI parity audit (found by cloud Codex)".

Rules: no tests weakened or skipped; run only oxlint and typecheck plus the new gate's own unit test. Keep functions small; why-comments only. One commit, message starting "audit(ai-parity):".
