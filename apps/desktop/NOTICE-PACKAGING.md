# Tovu distribution notices (T56, round 2)

## Acceptance contract

The desktop distribution must carry the checkout's nonempty `LICENSE`, `NOTICE`
and `apps/site-chat/public/remixicon-LICENSE.md`, in addition to the two Electron
notices already required. Stage their exact bytes as `LICENSE.tovu.txt`,
`NOTICE.tovu.txt` and `LICENSE.remixicon.txt` under `staging/licenses/`.
Missing, unreadable, empty or non-file sources refuse staging with the path and a
plain reason, without exposing filesystem error details. Validate all three
before copying any of them. Restaging replaces old bytes and retains Electron's
notices.

Electron-builder must explicitly copy all three to `Resources/licenses/` (Windows:
`resources/licenses/`). The existing post-package command must check every bundle
it already checks, including an explicit archive outside `release/`, and refuse
missing or changed bytes before printing success. Its references are the matching
checkout sources as well as staging: equal stale staging and packaged bytes must
not pass after a source change.

Tests precede implementation, using desktop's `node:test` runner, real temporary
trees, and injected filesystem/error ports. Cloud executes them; this dispatch
does not run tests, builds, installs or typechecks.

## Composition decision

This is a fixed Tovu redistribution policy, bound into `runStagePayload`,
`electron-builder.yml` and `runVerifyPackage`. Filesystem operations remain behind
injected ports. Round 1's Electron verifier stays intact. No dependency discovery,
license inference, SPDX interpretation or reusable notice generator is added.
Those need a Jini implementation before Tovu can consume them.

Root `NOTICE` describes repository-vendored files, including themes and test
fixtures that this desktop payload does not copy. It is not a complete inventory
of registry dependencies or bundled browser code. Their attribution remains a
follow-up; shipping these three texts does not assert legal completeness.

Actual installer/release checks, release marker matching, and host cleanup remain
separate cloud/owner work. No release version, workflow or live data is changed.
