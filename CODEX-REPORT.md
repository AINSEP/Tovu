# Coverage gap fill — tw265

Branch: `codex/cloud-cov-tw265`; base: `c1dc5b579a87563159df3318d6151328760f972f`.
Scope: the twelve dispatched files; no spec/ADR/CIC certification, production changes,
coverage runs, mutation runs, full suites, or coverage configuration changes.

## Guidance and validation constraints

Read `/workspace/Jini/AI-Dev-Shop/agents/tdd/skills.md`, test-design,
coding-foundations, testable-design-patterns, adversarial-test-design/SKILL.md and
the general-behavior/code-navigation guidance. The requested
`skills/adversarial-test-design/references/testing-mistakes.md` and
`harness-engineering/quality/coverage-integrity-policy.md` do not exist in the
supplied Jini checkout (including the tracked contents of their specified folders).
No substitute is claimed to be their Author Checklist. The author review below
uses the dispatch's explicit requirements and available skills.

The preinstalled `@jini-ai/*` links resolve to Jini 0.7.2; this branch requires
0.7.3-next exports. Initial plugin test attempts fail during module loading with
ERR_PACKAGE_PATH_NOT_EXPORTED, before any tests execute. Temporary published
packages under `work/` were used to validate without changing Jini or locks.
Aligned root/app node_modules links to the exact Jini versions in the branch lock,
updated temporary AG-UI core/encoder/proto packages to the locked 1.0.4, and built
`@tovu/contracts` output. None of these dependency/build artifacts are committed.

## Outcome matrix

| Boundary / state + input | Required outcome |
|---|---|
| Spellcheck / admin webview among unrelated contents | Create and focus the configured textarea, type `teh `, return the guest ID |
| Spellcheck / native builder and context-menu event | Preserve builder receiver, template and returned menu; retain the observed misspelling |
| Spellcheck / missing or closed admin guest | Preparation rejects with its diagnostic; reading a closed guest returns undefined |
| Spellcheck / menu has only unrelated suggestions | Reject replacement without modifying the text or closing the menu |
| Tier-2 / injected plugin probe then beforeSave | Publish the declared hook and the actual filter's patch |
| Readiness / degraded boot plus repeated daemon failures | Replace the daemon latch, preserve unrelated modules and global failure, then clear only the latch |
| Readiness / ready assistant entry | No failure reason and no snapshot mutation on clear |
| Host / external site remains starting through the wait budget | Refuse its URL without stopping its owner |
| Host / TLS enabled | Serving and pool URLs both use https |
| Compiled launch / daemon and site child | Use compiled entries without tsx or watch; reuse and dispose the site build root |
| Demand / pre-aborted caller | Reject before boot preparation or spawn |
| Desktop / successful reply races shutdown | Reject readiness and leave the connection withdrawn |
| Inherited IPC / service flag absent then present | Local supervision first, desktop registration only with the flag |
| Discovery / no record, foreign PID, matching PID | Stay unready until the matching record, with one spawn |
| Child stderr / incomplete UTF-8 at pipe close | Flush the decoder before persisting the final diagnostic |
| Warm child environment / local control keys and provider secret | Forward every allowed key, omit undefined OS entries and secret, preserve parent |

## Mutation table and author review

For every added or expanded behavior test, identify a concrete source mutation
that must make the test fail. These are review predictions; mutations were not run.
Author review for every row: real behavior is called; expected results are asserted
independently; the mutation changes an observable contract; all async work is awaited;
ports represent the effect boundary; state/temporary resources are restored; no
snapshots, sole existence assertions, skips, module-under-test mocks, or production edits.

| file:test | Mutation that must turn it red |
|---|---|
| `development/scripts/__tests__/desktop-spellcheck.unit.test.ts`: spellcheck preparation selects the admin webview, installs the editor and observes the native menu | In `development/e2e/support/desktop-spellcheck.ts`, choose the first webContents instead of the admin webview; remove textarea spellcheck/lang/focus; type another value; stop forwarding the native template; omit menu/misspelling capture; or read a different editor selector |
| Same file: spellcheck preparation refuses a missing admin guest and value reads tolerate a closed guest | Remove the missing-guest error or the optional access in `spellingEditorValue` |
| Same file: a native menu with no matching suggestion refuses replacement and leaves the editor unchanged | Replace the label lookup with the first menu item, or close the menu on refusal |
| `apps/website/src/server/runtime/plugin-tier2/__tests__/worker.unit.test.ts`: main() posts probe and filter replies using the injected importer | In `worker.ts`, drop the injected importer, bypass beforeSave execution, or post the probe reply for a filter request |
| `apps/website/src/server/__tests__/unit/readiness-state.unit.test.ts`: daemon failure replacement and clearing preserve a degraded boot's unrelated modules | In `readiness-state.ts`, force `ok: true`, append duplicate daemon failures, clear all modules, or recreate unrelated module objects |
| Same file: a ready assistant module is not a known failure and clearing leaves the snapshot untouched | Remove the lifecycle-status predicate, so name alone marks an assistant entry as failed |
| `apps/website/src/server/runtime/lifecycle/__tests__/compiled-lifecycle.unit.test.ts`: compiled daemon launch uses the compiled inbound entry without development preloads | In `daemon-supervisor.ts`, always select the `.ts` entry or always prepend development imports |
| Same file: compiled local sites launch the compiled child and share one disposable build root across launches | In `local-site-process.ts`, ignore `compiled`, enable watching in a compiled child, allocate a build root on every launch, or omit `rm` on disposal |
| `apps/website/src/server/runtime/lifecycle/__tests__/local-site-host-warm.unit.test.ts`: a sibling still starting in another host is refused without stopping that host's lease | In `local-site-host.ts`, call `supervisor.stop` for external starting sites, or return a still-starting URL |
| `apps/website/src/server/runtime/lifecycle/__tests__/local-site-host-tls.unit.test.ts`: a TLS warm host uses https for its own URL and its pool | In `local-site-host.ts`, hard-code http in the serving URL or supervisor scheme |
| `apps/website/src/server/runtime/lifecycle/__tests__/daemon-supervisor-wrapper.unit.test.ts`: an already aborted demand does not begin boot preparation or spawn a child | In `daemon-supervisor.ts`, remove the initial `signal.throwIfAborted` guard |
| Same file: shutdown after a desktop reply but before its readiness continuation refuses the late connection | Remove the shutdown guard after `await channel.request` in delegated readiness |
| Same file: an inherited channel delegates only with the desktop-service flag when no explicit parent is supplied | Make `delegationParent` ignore `process.send` or its desktop-service flag |
| Same file: readiness waits through absent and foreign registry records before accepting its own child | In `daemon-supervisor.ts`, accept a missing record, accept any non-null record without checking its pid, or skip readiness polling |
| `apps/website/src/server/runtime/lifecycle/__tests__/local-site-process.unit.test.ts`: stderr closure flushes an incomplete UTF-8 character before recording its final diagnostic | In `local-site-process.ts`, omit `decoder.end()` retention or record before flushing it; omitting `done()` also fails the bounded stream-completion wait |
| Same file: warm children inherit the full local control allowlist without undefined OS entries or owner secrets | Drop any warm allowlisted key, broaden inheritance to include provider secrets, stop filtering undefined OS entries, or mutate `parent` |

`worker-import-allowlist.integration.test.ts`: removed guards after assertions that
already prove a refusal. Stage and error-message assertions now run unconditionally.
`tier2-runtime.integration.test.ts`: replaced optional chains/fallbacks on asserted
activation records with explicit presence assertions and direct state/message checks.
These strengthen existing tests; they add no new test cases.

## Per-file disposition

- DONE `development/e2e/support/desktop-spellcheck.ts`: three behavior tests added
  in the existing desktop-spellcheck unit file; exercise both editor helpers and
  native callbacks through a small DOM and Electron effect ports.
- DONE `development/scripts/__tests__/desktop-spellcheck.unit.test.ts`: three tests
  added (names in mutation table); teardown restores the prior values directly,
  removing host-state-dependent cleanup branches.
- DONE `apps/website/src/server/runtime/plugin-tier2/__tests__/worker.unit.test.ts`:
  expanded injected-importer test to execute the registered filter and assert its patch.
- DONE `apps/website/src/server/runtime/plugin-tier2/__tests__/worker-import-allowlist.integration.test.ts`:
  remove unreachable assertion guards; preserve stage and refusal-message checks.
- DONE `apps/website/src/server/runtime/plugin-tier2/__tests__/tier2-runtime.integration.test.ts`:
  assert non-null activation and quarantine reason before direct checks.
- DONE `apps/website/src/server/runtime/lifecycle/readiness-state.ts`: two tests
  added in existing `src/server/__tests__/unit/readiness-state.unit.test.ts`
  (names in mutation table).
- DONE `apps/website/src/server/runtime/lifecycle/local-site-host.ts`: one external
  ownership test in the existing warm test, and one TLS URL test in a new unit file.
- DONE `apps/website/src/server/runtime/lifecycle/local-site-process.ts`: two tests
  in the existing unit file, plus a compiled-launch/build-root test in the new
  compiled lifecycle file.
- DONE `apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts`: four
  tests in the existing wrapper file, plus a compiled-launch test in the new file.
- DONE `apps/website/src/server/runtime/lifecycle/__tests__/warm-site-retirement.unit.test.ts`:
  no new cases; preserve close errors with Node's promisify rather than unreachable
  cleanup branches; replace an empty Promise executor with withResolvers; remove
  unused disabled/busy-path activity fakes and use assert.fail for a child kill
  that passive readiness inspection must never invoke. Assertions are preserved.
- DONE `development/scripts/__tests__/run-gated.test.ts`: remove the private
  fixture's unused optional parameter; all callers supply only the required object.
- DONE `development/scripts/__tests__/desktop-assistant-admission.integration.test.ts`:
  remove host-environment-dependent restoration branches while restoring the same
  prior environment and gate sites. No new cases.

## Validation

Only added/changed test files were executed, after sourcing
`/workspace/.tovu-build/env.sh`. No full suite, coverage or mutation run was made.
`--experimental-test-module-mocks` was used where the neighboring runner requires
it for dependency boundaries; no module under test is mocked.

| Changed test file (suffix relative to apps/website/src/server, unless development/) | Passing tests |
|---|---:|
| `__tests__/unit/readiness-state.unit.test.ts` | 11 |
| `runtime/lifecycle/__tests__/daemon-supervisor-wrapper.unit.test.ts` | 26 |
| `runtime/lifecycle/__tests__/local-site-host-warm.unit.test.ts` | 6 |
| `runtime/lifecycle/__tests__/local-site-process.unit.test.ts` | 15 |
| `runtime/lifecycle/__tests__/warm-site-retirement.unit.test.ts` | 14 |
| `runtime/lifecycle/__tests__/compiled-lifecycle.unit.test.ts` | 2 |
| `runtime/lifecycle/__tests__/local-site-host-tls.unit.test.ts` | 1 |
| `runtime/plugin-tier2/__tests__/tier2-runtime.integration.test.ts` | 5 |
| `runtime/plugin-tier2/__tests__/worker-import-allowlist.integration.test.ts` | 17 |
| `runtime/plugin-tier2/__tests__/worker.unit.test.ts` | 10 |
| `development/scripts/__tests__/desktop-assistant-admission.integration.test.ts` | 1 |
| `development/scripts/__tests__/desktop-spellcheck.unit.test.ts` | 7 |
| `development/scripts/__tests__/run-gated.test.ts` | 9 |
| **Total** | **124** |

All thirteen changed test files pass. Added 15 cases and expanded one existing
worker case. The changed-file assertion-safety check found zero regressions;
TypeScript parsing and `git diff --check` passed. No existing assertion was weakened.
The admission fixture briefly failed after replacing process.env: the production
origin resolver retains that object. Corrected the fixture to preserve identity,
restore only its changed key, and reran it successfully. This was a test edit
mistake, not a production bug.

## Existing coverage and skipped files

SKIPPED-ALREADY-COVERED whole files: none. Every dispatched file was processed.
Existing tests retained for paths already exercised include:

- `daemon-supervisor.test.ts`: unexpected signal logging, cooldown, crash cap,
  repeated port conflicts, manual restart and direct-child termination fallback.
- `daemon-supervisor-taskkill.unit.test.ts`: both SystemRoot/default Windows paths
  and failed taskkill fallback.
- `local-site-process-terminate.unit.test.ts`: discovery rejection, missing PID,
  child errors/exit listeners, detached-daemon identity and failed termination.
- `local-site-process-tls-ipv6.unit.test.ts`: TLS certificate forwarding, disabled
  TLS, both loopbacks, missing IPv6 and Error/non-Error IPv6 failures.
- `serving-host-singletons.unit.test.ts`: disabled/duplicate hosts, failed signal
  teardown, exit kill and overlapping old-host shutdown/replacement.
- `local-site-resume-boot.unit.test.ts`: delayed resume, disabled paths,
  cancellation and error logging.

These existing unchanged files were read, not executed for this task.

## Exceptions, bugs and files left

No EXCEPTION-kind or ARTIFACT rows were added. Eight REFACTOR rows were added to
`development/coverage-exceptions.md`, using its exact four-column format:

| File:lines | Unreachable obligation / proposed public-contract refactor |
|---|---|
| `apps/website/src/server/runtime/lifecycle/local-site-host.ts:35` | Running states always have a URL; discriminate LocalSiteState so the impossible arm disappears |
| `apps/website/src/server/runtime/lifecycle/local-site-process.ts:150` | Node spawn/termination never reads or writes this registry; require only the removal port |
| `apps/website/src/server/runtime/lifecycle/local-site-process.ts:250` | Termination never subscribes or omits signal options; use a termination-only process contract |
| `apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts:191` | Adapted private kill is always given SIGTERM options; narrow the port contract |
| `apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts:707` | IPC withdrawal failures are Error objects; make that contract explicit and remove the non-Error arm |
| `apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts:727,751,766` | A configured local singleton always has preparation; store them together |
| `apps/website/src/server/runtime/plugin-tier2/__tests__/tier2-runtime.integration.test.ts:72-75` | Required in-process importer must never run for tier-2; discriminate source contracts |
| `development/scripts/__tests__/desktop-assistant-admission.integration.test.ts:28,42,72` | Admission-only setup requires later-phase execution/stream callbacks; split ports by phase |

Production code was left unchanged as directed. These are public-contract
refactor proposals, not manufactured tests that invoke forbidden callbacks.
BUG list: none demonstrated. Files left unvisited or tests left failing: none.
The owner must confirm raw coverage in its permitted runner; this Cloud task
cannot certify measured percentages. In particular, the anonymous-function IDs
and reported line offsets were not accompanied by LCOV/source-map artifacts, so
new measurements may reveal residual gaps beyond these static expectations.

## New test files

- `apps/website/src/server/runtime/lifecycle/__tests__/compiled-lifecycle.unit.test.ts`
- `apps/website/src/server/runtime/lifecycle/__tests__/local-site-host-tls.unit.test.ts`

## Expected metrics after these tests

These are static expectations, not measured results. `100*` means expected 100%;
`<100†` means known unreachable obligations remain, documented by the REFACTOR
rows above. Compiled tests preserve source maps to the original TypeScript.
The table deliberately does not invent exact raw percentages for those rows.

| file | lines% | branches% | functions% expected after tests | exception rows added |
|---|---:|---:|---:|---:|
| apps/website/src/server/runtime/lifecycle/__tests__/warm-site-retirement.unit.test.ts | 100* | 100* | 100* | 0 |
| apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts | 100* | <100† | 100* | 3 REFACTOR |
| apps/website/src/server/runtime/lifecycle/local-site-host.ts | 100* | <100† | 100* | 1 REFACTOR |
| apps/website/src/server/runtime/lifecycle/local-site-process.ts | 100* | <100† | <100† | 2 REFACTOR |
| apps/website/src/server/runtime/lifecycle/readiness-state.ts | 100* | 100* | 100* | 0 |
| apps/website/src/server/runtime/plugin-tier2/__tests__/tier2-runtime.integration.test.ts | <100† | 100* | <100† | 1 REFACTOR |
| apps/website/src/server/runtime/plugin-tier2/__tests__/worker-import-allowlist.integration.test.ts | 100* | 100* | 100* | 0 |
| apps/website/src/server/runtime/plugin-tier2/__tests__/worker.unit.test.ts | 100* | 100* | 100* | 0 |
| development/e2e/support/desktop-spellcheck.ts | 100* | 100* | 100* | 0 |
| development/scripts/__tests__/desktop-assistant-admission.integration.test.ts | 100* | 100* | <100† | 1 REFACTOR |
| development/scripts/__tests__/desktop-spellcheck.unit.test.ts | 100* | 100* | 100* | 0 |
| development/scripts/__tests__/run-gated.test.ts | 100* | 100* | 100* | 0 |
