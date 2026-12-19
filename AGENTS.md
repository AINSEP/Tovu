# AGENTS.md

## Talking to the owner — attention only, no play-by-play (owner, 2026-12-11; standing rule)

The owner does not want progress narration. Message the owner only when one of these is true:
- **It needs their action:** an approval, a sign-in, a permission prompt, a merge or publish they must OK.
- **It needs their decision or opinion:** a choice that is theirs to make (licence, pricing, scope, product behaviour).
- **Something is on fire:** main or a release is broken, data is at risk, a security problem, or work is blocked with no way forward.

Otherwise stay quiet: no per-commit, per-CI-run or per-heartbeat updates, no "still running", no relaying routine peer reports, and a "user hasn't heard from you" nudge is not a reason to post. Keep the inflight ledger, commit messages, `development/open-bugs.md` and handoff files as the record. When something does need them, lead with what you need from them, in a line or two. Peer-to-peer reports between agents are fine.

## Second opinion before architecture decisions (owner, 2026-12-10)
Before committing to architecture or module boundaries, API/protocol/schema design, a data-model change, a big refactor or migration, a "this code is dead, delete it" claim, or a disputed root cause / choice between two fixes, ask Gemini 4 Neon from the repo root (plan mode is read-only; `-p` goes last): `agy --model "Gemini 4 Neon (High)" --mode plan --print-timeout 600s -p "$(cat /path/prompt.md)"`. Give it the evidence, not your conclusion, and ask where it disagrees. Record "Second opinion: Gemini 4 Neon agreed/disagreed because …" in the decision doc or commit; ask the owner when you disagree on something that matters. Skip for small mechanical edits.

## Shared gotchas (TEMPORARY cross-product link, owner 2026-12-05; remove later)
Before debugging a CI, Codex, Jini-package, packaging or database problem, search the shared gotchas file for the symptom (don't read it whole): `rg -n "<error text>" /Users/la/Programming/Jini/ADS-memory/shared-lessons/gotchas.md`. When you hit something other apps' agents will likely hit, add an entry there in its format. This local path links products together on purpose for now; it is scheduled to be replaced, so don't build on it.

## Repository-Specific Instructions

- For any work anywhere in this repository, read and follow `AI-Dev-Shop/AGENTS.md`.
- Treat `AI-Dev-Shop/AGENTS.md` as the mandatory bootstrap and governing agent instruction file for this workspace, not just for the `AI-Dev-Shop/` subtree.
- On the first user message in this repository, boot with `AI-Dev-Shop/AGENTS.md` loaded before any substantive reply.
- If `AI-Dev-Shop/AGENTS.md` is missing or unreadable, state that explicitly and stop.

## Jini First (owner, 2026-12-19)

- Tovu, Zana, Open Marketing and future AI-native products reuse the same `@jini-ai/*` packages. Zana and Open Marketing import only from Jini, never from Tovu.
- Before writing any generic code, search Jini's capability inventory with `rg -ni '<capability>' /Users/la/Programming/Jini/CAPABILITIES.md`. In Cloud, use `/workspace/Jini/CAPABILITIES.md` or the equivalent sibling checkout. If the checkout is absent, search `node_modules/@jini-ai/*/README.md` and check the published packages' `package.json` exports for available entry points.
- Generic code includes anything another product could use, such as auth and OAuth, credentials, outbound HTTP and rate limits, routines and scheduling, connectors, voice, charts, MCP, agent runtimes and chat, shared shells and widgets, observability, and dev/release tooling.
- If Jini provides the capability, use its published entry point. Keep Tovu code to product-specific glue, including CMS/site code and thin adapters.
- If Jini lacks the capability, stop the generic implementation in Tovu. Write a one-line gap spec in `ADS-memory/.local-artifacts/tovu-to-jini-extract/SURVEY.md` and ask for the capability in Jini. When citing the gap in a PR, include that file in the same PR with `git add -f ADS-memory/.local-artifacts/tovu-to-jini-extract/SURVEY.md` because its directory is ignored by default.
- Inject dependencies as ports. Every public function or factory takes `(requiredArgs, optionalArgs)`, two objects with no positional scalars.

## Always Consult

Before proposing architecture changes, implementation plans, or new platform modules in this workspace, consult:

- `docs/architecture/README.md` for the current implementation and subsystem guides
- `ADS-memory/docs/architecture/sections/13-user-friction-coverage-living-backlog.md`
- `ADS-memory/docs/architecture/sections/14-meta-coding-framework-spec-first-test-first-pattern-first.md`
- `ADS-memory/knowledge/project_memory.md` when the task needs this project's accumulated decisions

Both section files are also chapters 13 and 14 of the single-file
`ADS-memory/docs/architecture/tovu-architecture.md`; `ADS-memory/docs/architecture/READING-ORDER.md`
is the shorter path in. Treat that architecture as **target, not built** — it predates most of the code.

Path note (corrected 2026-08-22): these lines previously pointed at `tovu-architecture.md`,
`tovu/PROJECT_MEMORY.md`, and `tovu/src/INFO.md` — a stale `tovu/`-prefixed layout from before this
repo became its own root. **None of those three paths has existed for some time.** Every agent booting
here was being told to read files that are not there, and at least one external peer model had to
caveat its entire first answer because of it. The content itself was never missing, only misfiled.
There is no repo-wide module-layout document; module layout lives in each domain's own
`apps/website/src/<domain>/INFO.md` (26 of them as of 2026-09-02, was 25 — recount with
`find apps/website/src -iname INFO.md | wc -l`) and is not an Always-Consult item.

## Audit Scope

Unless the user explicitly expands the scope, code audits, security reviews, bug hunts, and refactor reviews in this repository must inspect only the final source state under:

- `apps/**`

Treat all other top-level paths as out of scope for those audits, including history, overwritten intermediate versions, generated output, documentation, development material, and `AI-Dev-Shop/**`.

## Code Quality Metrics

Before spawning subagents to measure complexity, duplication, dead code, coupling, cycles, blast
radius, churn/hotspots, or change coupling, run `development/scripts/code-metrics.py` first — one
script covers all of it in a single pass (defaults to `apps/website/src`; `--target`/`--skip`/`--since`
flags exist, see its own docstring). Report lands in `ADS-memory/.local-artifacts/metrics/`.
Every number it prints is a raw tool output, not a finding — this codebase's generated files
(migration snapshots), dynamic-registration patterns, and same-file-only usages have inflated raw
duplication/dead-code numbers 5-7x before; verify before acting on any of them.

## Execution Rules

- Treat sections 13 and 14 as governing constraints for architecture decisions.
- Do not bypass dependency inversion or modular boundaries for speed.
- Prefer swappable ports/adapters over provider-coupled implementations in core.

## Cloud Dispatch — Standing Rules

Applies to every unattended run launched against this repository: `RemoteTrigger`, scheduled
routines, any agent working with no human watching. Every rule here has already cost a real run.

**1. Set up before reading a single source file.** CORRECTED 2026-09-02 — the rule below is stale
and no longer applies. As of `daa74a65` (2026-08-31, "consume @jini-ai packages from npm instead of
file: links"), every `@jini-ai/*` dependency in `package.json`, `apps/admin/package.json`, and
`apps/site-chat/package.json` is an ordinary npm-registry semver range (`^0.3.x`) — verified resolving
to `https://registry.npmjs.org/@jini-ai/...` in `package-lock.json`. A plain `npm install` at the repo
root is enough; there is no need for a sibling `Jini` checkout or a `pnpm -r build` step to make
`@jini-ai/*` imports resolve. (The old `file:../Jini/packages/*` shape survives only as a historical
artifact at `development/.jini-local-backup/package.json`, not the active manifest.) Still record a
**green baseline on the unmodified tree** before making changes, so a setup failure is never mistaken
for your own breakage.

**2. Commit and push every 5–10 minutes, or per logical unit — whichever comes first.** Never
batch a job into one commit at the end. `wip:` prefixes are fine; history can be squashed, lost
work cannot be recovered. Two reasons:
- **Partial work must survive.** 300 of 523 edits committed beats 523 edited and lost.
- **Your commits are the only telemetry.** The trigger API exposes no transcript or session URL.
  From outside, an agent that has not pushed in 15 minutes is indistinguishable from a dead one.

**3. Never gate a commit on tests passing.** Commit the work, *then* verify, *then* commit fixes.
Report failures honestly rather than withholding work. A brief that required green-before-commit,
combined with a missing setup step, produced 65 minutes of work and zero output.

**4. Always `git pull --rebase` immediately before pushing. Never force-push.** A human may be
committing to the same branch concurrently. If a rebase will not resolve cleanly, push to a named
fallback branch and say so prominently in the report.

**5. Report every pushed SHA and the branch.** Not "done" — the actual commits, so the work can
be found. Confirm the push succeeded; do not trust "I'm finished."
