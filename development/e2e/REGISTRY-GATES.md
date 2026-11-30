# Web and desktop registry gates

T34's repeatable source gates cover the browser/Electron files recorded in
`development/UNRUN-TESTS.md`. They are authored but have not been executed by this dispatch.
Historical registry entries remain append-only; a registry entry is not passing evidence.

From the repository root, on a prepared cloud machine:

```sh
npm run e2e:registry -- web
npm run e2e:registry -- desktop
```

`npm run e2e:registry` runs both targets sequentially, continuing to gather the next stage's
evidence if an earlier stage fails. The final exit is nonzero if any selected stage fails.
The runner accepts only `all`, `web`, or `desktop`; filters, snapshot updates and retries cannot
be appended to this gate. Use the existing `e2e:journeys`/`e2e:desktop` commands to investigate
an individual failure, then rerun the complete relevant registry target.

The cloud coordinator must prepare the locked dependencies, Playwright Chromium, and a fresh
admin build. Desktop additionally needs Electron and a desktop session (or Xvfb on Linux).
Its existing global setup builds and checks renderer/preload freshness. Web startup keeps its
existing server/site-chat setup. Compare screenshots on the baseline's platform; missing or
different snapshots fail, and these commands never update baselines. The registry runner does
not install dependencies. Allow enough job time for real server boot/relaunch journeys.

## What each target proves

| Stage | Selection | Boundary |
| --- | --- | --- |
| `web` | 15 registry files: W1–W12, scripted tool-call, `site-import.journey.ts`, `release-0113-ui.journey.ts` | Chromium plus the existing separate SQLite media project; no paid/live tests |
| `pages-pin` (part of `web`) | The exact `[unrun-edit] HTML written in the editor is saved and rendered in the sandboxed preview` test in `pages.pins.journey.ts` | Successor of deleted `development/e2e/pages-editor.spec.ts`; its HTML rendering and exact sandbox assertions remain intact |
| `desktop` | D1–D7: smoke, add-site, site-webview, global-chat, site-lifecycle, settings, multi-instance | Source Electron build, scratch profiles/sites, existing process/bridge guards |

The Pages pin runs as a separate stage because that consolidated file also contains an
intentionally retired same-origin preview scroll-memory test. That test is outside the historical
registry row; its existing skip and all existing assertions are unchanged. The current sandbox
pin requires `allow-forms allow-popups allow-scripts`, without `allow-same-origin` or top navigation.

The 0.1.13 A1/A8 tests remain durable regressions even though their filenames describe an old
release. A1's scripted local-model flow is included; its `@live` model-choice variant is excluded
by the existing journeys config. Source gates clear inherited paid-agent, packaged-app and site
descriptor switches without modifying the caller's environment. `TOVU_JOURNEY_PORT_BASE` remains
available for coordinator lanes. Schedule registry invocations serially unless each lane also
isolates its ports and shared build work.

## Evidence and failure rules

Each invocation creates a new `development/test-results/registry-gates/run-*/` directory with
`summary.json` and a JSON evidence file for every attempted stage. Each stage also gets its own
`<stage>/test-results/` and `<stage>/html-report/` so later stages cannot erase earlier traces or
HTML diagnostics. Ordinary journey commands retain their existing output locations. Summary paths are relative;
the summary records `GITHUB_SHA` when provided, UTC time, Node version, OS and architecture.
Retain the entire directory, including Playwright reports/traces, in cloud artifacts. Outside
GitHub Actions, record the tested revision alongside these artifacts (`revision` is otherwise null).

A passing stage requires every selected file to be collected, the named Pages pin when applicable,
and exactly one passing attempt for every collected test. Missing files, missing bodies, skips,
expected failures, retries, unexpected files/projects, setup errors, timeouts and interruption fail.
The coordinator also requires a zero Playwright exit; missing, malformed, negative or mismatched
evidence fails even when that exit is zero. The evidence reporter is additive and never returns
a passing override that could erase a failure from the existing site-cleanup reporter.

Evidence JSON contains test titles, relative file names, projects and attempt statuses. It omits
error bodies, environment values and attachments; use the existing diagnostic reports for failures.
Unit tests for the runner use injected process ports and real temporary evidence files:

```sh
node --import tsx --test development/scripts/__tests__/registry-journey-evidence.test.ts development/scripts/__tests__/run-registry-journeys.test.ts
```

## Separate release and live acceptance

This source registry gate does not certify an installed release. Continue the packaged journeys
in `apps/desktop/RELEASING.md`, including
`TOVU_E2E_DESKTOP_APP="/path/to/Tovu.app" npm run e2e:desktop:app` on each target machine.
The existing packaged harness deliberately skips two source-contract D1 checks; defining separate
strict packaged evidence is a follow-up. Two-site/shared-daemon release gates and the model-backed
packaged-chat smoke also remain separate acceptance evidence.

Real Supabase SQL/DCR, provider-key switching and other `@live`/`@real-service` journeys still need
explicit live-account dispatch. The owner decisions about running paid suites on request and
placing broader gates pre-push versus CI remain open. This change adds callable commands and
does not modify CI workflows, release policy or coverage gates.
