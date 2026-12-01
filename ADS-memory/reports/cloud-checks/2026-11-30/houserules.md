<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: Codex CHECKER for Tovu branch codex/fix-houserules-tovu (stack integ/todos-tovu -> assist-on -> keys-first -> house-rules, plus a Codex fix for its CI failures, NOT yet tested). Owner decisions 2026-11-30: every assistant capability defaults ON; bash on but tools-first; Shared Keys reused; always-on house rules. Approvals/confirmation cards for write/publish/policy-gated tools must STILL ask. Tests that only pass once Jini 0.7.5 is published (Jini main has the Jini side; this env's /workspace/Jini may be older) -> NEEDS PUBLISHED JINI.
CLOUD RUN NOTES: you are in the Codex Cloud "Tovu Build" environment. FIRST: cd /workspace/Tovu && git fetch origin codex/fix-houserules-tovu && git checkout -b codex/cloud-check-houserules origin/codex/fix-houserules-tovu (Jini is at /workspace/Jini; do not change it). Then source /workspace/.tovu-build/env.sh and run ONLY the test FILES that contain the tests listed below (website/desktop/root: node --import tsx --test <file>; apps/admin: cd apps/admin && npx vitest run <file>). Fix what still fails, re-run those files until green or classified. Commit on codex/cloud-check-houserules and push it (never main, never force).
RULES: Never delete or skip a test; never weaken an assertion just to pass; no .only, no ts-ignore/expect-error, no `as any`. Production fixes minimal and only when the test proves a real break. Functions <=50 lines; complexity <=10; exact types; all custom hooks injected as props. NO REPO-WIDE SEARCH: find each test with `git grep -l "<exact test name words>" -- apps/ packages/ development/` limited to the app/package the suite label names. Do NOT run full suites, coverage or mutation runs. Node 24 V8 `jit_page` / PGlite native aborts are a known CI flake: if a file only fails that way, mark it FLAKE and change nothing.
REPORT: write CODEX-REPORT.md at the repo root (commit it on your branch): per listed test -> file -> PASS now / FIXED (what, files) / FLAKE / NEEDS PUBLISHED JINI / NEEDS OWNER (why); then the exact test commands you ran and their final pass/fail counts.

LISTED TESTS / ERRORS (from the CI run before the fix):
Admin tests | defaults the dock's runtime toggles ON
Admin tests | defaults thinking and usage display ON
Admin tests | src/components/AssistantDock/__tests__/use-assistant-runtime-preferences.hooks.unit.test.ts > defaults the dock's runtime toggles ON
Admin tests | src/components/AssistantDock/__tests__/use-chat-display-preferences.hooks.unit.test.ts > defaults thinking and usage display ON
Desktop tests | a turn snapshots the tracked site and projects fresh owner grants into Claude arguments and the overlay
Root tests | A cancelled delegated confirmation executes zero times and rejects late approval
Root tests | An expired delegated confirmation executes zero times and rejects late approval
Root tests | G3 remembered: delivery ignores a forged always choice and asks on every call
Root tests | G3 remembered: delivery ignores a forged chat choice and asks on every call
Root tests | G3 remembered: delivery ignores existing matching chat and Always allow grants
Root tests | G3 remembered: publication requires each call's approval and never offers a remembered scope
Root tests | OD-4: Chrome is off by default from both owners of the default
Root tests | a cancelled write call changes nothing and requests no token
Root tests | a confirmed write tool call runs end to end through the registry, approval owner and host capabilities
Root tests | a connectionRef inside payload data is data: the card shows the call's own account and the write runs
Root tests | a declined policy-gated call returns the host's result verbatim and sends nothing
Root tests | a local env kill switch locks the owner's switches with a reason instead of snapping back
Root tests | a policy-gated call abandoned while the card was open is not sent
Root tests | a policy-gated call asks the host with the full, destructive publication request
Root tests | a policy-gated call re-checks liveness and permission before asking, then Jini re-checks after approval
Root tests | a policy-gated call with no host confirmer is refused after the checks and nothing is sent
Root tests | a policy-gated card lists schema-declared and argument-derived write-shaped inputs
Root tests | a remote declaring publication loses reviewed read-only metadata
Root tests | a surface whose declaration changed before confirmation is refused, and its handler never runs
Root tests | a write call refuses when no human can be asked, and nothing runs
Root tests | a write tool asks through the process's confirmation transport, with the plugin's disclosed rows
Root tests | agent_plugins_update: catalog and risk match the install tool; approval always asks
Root tests | agent_plugins_update: without a human confirmation an enabled plugin is not updated
Root tests | an account switched after confirmation is refused at token time, so the write never runs
Root tests | an approved policy-gated call is sent once, with the approved arguments, without a second card
Root tests | an executable plugin tool in family agent-plugin-write is classified publish/policy
Root tests | an operator with no stored row reads the defaults from the default layer
Root tests | apps/website/src/platform/db/migrations/__tests__/archive-legacy-commerce.test.ts
Root tests | assistant runtime preference: useClaudeInChrome is a per-person boolean defaulting ON (owner decision 2026-11-30)
Root tests | bridge approval still waits for a person's cancel card answer
Root tests | bridge approval still waits for a person's confirm card answer
Root tests | change_sets_revert: no channel or a cancelled confirmation leaves the applied edit intact
Root tests | disable while confirmation is pending prevents execution; a refresh removes every admin tool
Root tests | every admin execution path receives the same vendor-neutral learning pointer
Root tests | federateSession enumerates the session once and registers through the host policy adapter
Root tests | fresh and resumed in-app launches honor user MCP false and disclose native permissions
Root tests | fresh and resumed in-app launches honor user MCP true and disclose native permissions
Root tests | fresh and resumed in-app launches honor user MCP undefined and disclose native permissions
Root tests | host bridge approval cannot authorize a confirmation-required action without a human channel
Root tests | n06: send_email card marks permanent deletion accurately
Root tests | only read, edit and trash run directly; every other or unknown class asks
Root tests | publish_content_publish opens the approval card before any publish when the policy asks
Root tests | registers the three Chat settings → Display keys per operator with the owner's defaults
Root tests | security: an admin action whose account is switched while its approval waits is refused at token time
Root tests | security: capabilities an assistant-run admin action kept cannot reach its confirmed account from a later read
Root tests | security: the composition gives the assistant's tool registrar and the admin screen's connections ONE frozen-account map, so an admin action the assistant runs is pinned
Root tests | tab wrapping defaults ON in the registered interface definition
Root tests | the commerce runtime receives the route authorizer and an askHuman that shows the verified-outcome card, resolving with the human decision
Root tests | the real commerce card shows stored facts and decline writes no payment state
Root tests | vendor neutrality end to end: a second provider plugin connects, stores sealed tokens, runs a confirmed write tool, a surface action and a push form delivery
Root tests | write defaults to the existing confirmation card and returns the screen handler URL only after confirmation
