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
The source targets are `all`, `web`, and `desktop`; `all` runs only source stages. The separate
`packaged-desktop` target requires a downloaded app (see below). Filters, snapshot updates and retries
cannot be appended to this gate. Use the existing `e2e:journeys`/`e2e:desktop` commands to investigate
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
| `packaged-desktop` (explicit target) | The same seven D1–D7 files, with the two exact source-contract D1 exclusions recorded | Downloaded macOS `.app`, bundled CLI/admin, fresh profiles/sites, bundle identity |

The Pages pin remains a separate stage to preserve the historical registry row's exact boundary.
The consolidated file's retired same-origin scroll-memory check has a new executable opaque-preview
remount regression; it is outside this stage's exact title selection. The current sandbox pin
requires `allow-forms allow-popups allow-scripts`, without `allow-same-origin` or top navigation.
See [pin reconciliation](PIN-RECONCILIATION.md) for its history, focused cloud commands and remaining drift.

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
and exactly one passing attempt for every collected test (apart from the two packaged exclusions below). Missing files, missing bodies, other skips,
expected failures, retries, unexpected files/projects, setup errors, timeouts and interruption fail.
The coordinator also requires a zero Playwright exit; missing, malformed, negative or mismatched
evidence fails even when that exit is zero. The evidence reporter is additive and never returns
a passing override that could erase a failure from the existing site-cleanup reporter.

Evidence JSON contains test titles, relative file names, projects and attempt statuses. It omits
error bodies, environment values and attachments; use the existing diagnostic reports for failures.
Unit tests for the runner use injected process ports and real temporary evidence files:

```sh
node --import tsx --test development/scripts/__tests__/registry-journey-evidence.test.ts development/scripts/__tests__/run-registry-journeys.test.ts development/scripts/__tests__/packaged-registry-evidence.test.ts development/scripts/__tests__/run-packaged-desktop.test.mjs
```

## Packaged registry acceptance

On a prepared Mac with a downloaded and unpacked release, run either equivalent command:

```sh
TOVU_E2E_DESKTOP_APP="/path/to/Tovu.app" npm run e2e:desktop:app -- --registry
TOVU_E2E_DESKTOP_APP="/path/to/Tovu.app" npm run e2e:registry -- packaged-desktop
```

The existing resolver also accepts the bundle's `Contents/MacOS` executable. The public variable
above is required; an inherited internal target cannot replace it. This gate never falls back to
a source app or builds renderer/admin assets. It uses the existing bundled CLI fixture path,
scrubbed child environment, fresh profiles and shutdown guards. Dependencies and a desktop session
must already be available. The resolver currently supports macOS `.app` bundles only; this command
does not certify Windows installers. Run both downloaded Mac architectures on their matching machines.

The packaged manifest requires these exact `smoke.desktop.ts` titles to be collected once and
skipped once, and records their reasons as `exclusions`:

- `launch lands on Websites with every section present and the tracked site's card`
- `clicking every inert section and the Settings gear keeps the Websites screen drawn`

Both compare the checkout's section definitions with the app, so they remain source checks.
Renaming/removing either title, executing either unexpectedly, or skipping any other body fails
certification. Smoke must still execute its reload/bridge and narrow-window bodies. All seven
files require release-safe executed tests; exclusion rows alone cannot satisfy a file.

Global setup writes `packaged-bundle.json` beside `packaged-desktop.json`. Its version, bundle
name, relative executable, file count, byte count and `bundleSha256` are copied into the test
certificate and `summary.json`. Missing or malformed identity fails even with a zero child exit.
The `tovu-app-tree-sha256-v1` digest covers a sorted traversal of the entire `.app`: relative
entry names, file/directory permission bits, file sizes/content hashes and symlink target text.
Symlinks are not traversed (macOS frameworks contain cycles). One shared 1 MiB buffer bounds
file-reading memory. Absolute bundle paths, timestamps and extended attributes are excluded.
The digest identifies the unpacked app; it is not the downloaded installer checksum or a signing
attestation. Preserve the original release asset/checksums alongside this evidence, and keep the
bundle unchanged throughout the run. `revision` identifies the harness checkout, while `bundle`
identifies the downloaded app. Hashing the complete bundle adds disk I/O before journeys start.

Retain the entire new `registry-gates/run-*` directory, including packaged diagnostics. For
individual investigations, the ordinary `e2e:desktop:app` command still accepts Playwright filters;
only its explicit `--registry` mode produces the complete D1–D7 packaged certificate. Additional
desktop files such as spellcheck, two-site/shared-daemon gates and model-backed packaged-chat smoke
retain their separate commands and acceptance evidence.

## Separate live acceptance

Real Supabase SQL/DCR, provider-key switching and other `@live`/`@real-service` journeys still need
explicit live-account dispatch. The owner decisions about running paid suites on request and
placing broader gates pre-push versus CI remain open. This change adds callable commands and
does not modify CI workflows, release policy or coverage gates.
