# AG-UI adapter plan — Opus approval (11-28)

APPROVED (owner 11-28: "let's do the AG-UI adapter for the chat"; Codex builds, Opus cloud verifies) with these amendments, which win over the plan:
1. No npm publish, no prerelease workflow, no registry version, no lockfile/package.json version bumps for Jini chat (plan step "Handoff" and lane 3's package.json/lock edits are DROPPED). Tovu consumes the new Jini subpaths through the linked packages the same way earlier extraction lanes did. Add the two new subpaths to chat's package.json exports (that is source, not a release).
2. Codex does NOT run tests, builds or typecheck. Write tests first, then production code. The Opus cloud run verifies every checkpoint later in the order of plan section 4.
3. All owner-decision defaults in section 5 stand (existing @jini-ai/chat; keep official HttpAgent for admin; no persistent approvals; keep legacy visitor wire, admin canary off, P26 rejection).
4. Desktop boundary in section 4 stands: never touch apps/desktop/**, packages/daemon/src/host/**, daemon run-service files, Jini server/kernel assembly, registry tool-catalog files, Tovu root package.json/package-lock.json (desktop lanes on the same branch own those).
5. Load AI-Dev-Shop/skills/anti-over-engineering/SKILL.md; report Production LOC +A/-D per repo per lane against the lane's starting commit.
6. Rules: inject everything; args (required, _optional = {}); fn <= 50 lines (non-UI), complexity <= 10; no re-export shells or forwarding files; Jini neutral (no 'tovu' text, no React/Express in neutral chat imports); no ts-ignore/expect-error/as any; never edit guards/thresholds/baselines except api-baseline/jini-ai__chat.json named by the plan; keep goldens byte-for-byte (no fixture regeneration).
