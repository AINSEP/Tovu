# Task #20 (owner 2026-12-02): architecture docs for Tovu, so other agents and apps answer "how does X work" themselves

Repo: AINSEP/Tovu, branch fix/jini-0715-wiring. Push to branch `codex/arch-docs-20`.

Write `docs/architecture/` from the CURRENT code (read it; do not trust old docs, ADRs may be stale; where code and an ADR disagree, say so):
- `README.md`: one-page map: apps (website/server, admin, site-chat, desktop), packages, what Tovu owns vs what comes from @jini-ai/* packages, request flow, where data lives.
- One file per subsystem, about 1-3 pages each: `server-and-routes.md`, `database-and-migrations.md` (node:sqlite driver seam, ADR-066 migrations), `ai-assistant.md` (tool registry, presets, daemon, BYOK, MCP, error reporting/incident path), `admin-app.md` (hook injection pattern, kUInetic tokens, AdminShell from Jini), `themes-and-rendering.md`, `plugins.md`, `desktop-app.md` (Electron main/preload/renderer, IPC contracts, sandboxing), `security-and-auth.md` (site token, owner sign-in, consent/trackers), `testing-and-ci.md` (node --test root, Vitest admin, test-branch affected-shard plan, nightly, coverage-report, pre-push gates).
- Each file: purpose, key files with paths, data/control flow, extension points ("to add a new X, do Y"), known gotchas. Every claim cites a path. No marketing, no future plans.
- Add one line in the root AGENTS.md "always-consult docs" list pointing at docs/architecture/README.md.

Plain, short sentences. No code changes. One commit, message starting "docs(architecture):".
