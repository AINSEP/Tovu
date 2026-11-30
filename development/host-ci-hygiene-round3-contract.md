# T55 round 3 acceptance contract

## Reviewed completed moves

Extend the existing repository-specific moved-specifier inventory only for the
nine deletions recorded as fixed by `m24-w2all-parallel-extraction` in
`development/open-bugs.md:1972`. Current host adapters/tests import these Jini
owners and the old production modules are absent. This is inventory maintenance
of the existing scanner, not a new reusable module or a claim that all extractions
are complete.

| Deleted path under `apps/website/src/features/` | Current owner |
|---|---|
| `pages/tool-registrations` | `@jini-ai/cms/pages/tool-registrations` |
| `post/content-stats-tool` | `@jini-ai/cms/posts/content-stats-tool` |
| `project-keys/tools` | `@jini-ai/user-management/project-keys/tools` |
| `project-keys/site-references` | `@jini-ai/user-management/project-keys/site-references` |
| `plugin-runtime/install-source` | `@jini-ai/plugins/runtime/install-source` |
| `media/library-save-attachment` | `@jini-ai/cms/media/site/library-save-attachment` |
| `media/promote-chat-attachment` | `@jini-ai/cms/media/site/promote-chat-attachment` |
| `newsletter/confirmation` | `@jini-ai/user-management/newsletter/confirmation` |
| `newsletter/subscriptions` | `@jini-ai/user-management/newsletter/subscriptions` |

For each move, temporary source trees must reject old alias/relative imports and
revived shells, and accept imports from the current owner. Keep the original
three entries and assertions. Real-checkout scanning remains a cloud check.

## Local blocking-step reconciliation

Use the checked-in `.github/workflows/ci.yml` as the source for command parity;
do not edit it or claim its hosted enablement state. The local runner must run
every build-and-test blocking check, including tests typechecking, theme canaries,
size/hooks/env/why/error checks, admin copy tests, and the existing omitted guards.
Keep additional local guards and opt-in full-suite/route-coverage modes. Run all
checks after a check failure and fail the final summary. Setup prerequisites stop
the runner on failure, because later gates would otherwise report invalid evidence.

Use a portable reviewed base (`CI_LOCAL_BASE_REF`, default `origin/main`) for
persisted names and diff ratchets; a missing base must fail with fetch/selection
guidance. The persisted-name check uses the same merge-base/bootstrap rule as CI.
Run SDK build as a prerequisite. Installs stay outside this gate runner: callers
must already have root/admin dependencies installed, as in prior rounds.

Exercise the actual Bash entrypoint with observable executable PATH fakes. Cover
each newly added command failing, later gates still running, command arguments
and working directories, diff-base propagation, and prerequisite failures.
Tests/builds/installations/typechecks are written for cloud execution only.

### Reconciled checked-in command list

All 20 `gate-*` steps in `build-and-test` have matching local commands and working
directories. The workflow-reading test catches additions or argument drift.

| Workflow check | Local command |
|---|---|
| Root and tests typechecks | `npm run typecheck`, `npm run typecheck:tests` |
| Shipped theme canaries | Same two explicit node:test files; local concurrency bounded |
| Boundaries, architecture, inventory | `npm run check:boundaries`, `check:architecture`, `check:inventory` |
| Complexity, size, hooks, env ratchets | `npm run check:complexity`, `check:size`, `check:hooks`, `check:env` |
| Why-comments | `npm run check:why-comments -- --merge-base` |
| Error rule copies | `npm run check:error-rule-copies` |
| Seed drift, coverage integrity, seal AAD, default credential | Their same named npm checks |
| Test safety | Same npm check, with the selected local review ref passed explicitly |
| ESLint import boundaries | Same four disabled size/complexity rules; separate ratchets enforce debt |
| Admin copy | Same two Vitest files, `--no-install`, `--maxWorkers=2`, admin cwd |
| Admin typecheck | `npm --prefix apps/admin run typecheck` |

Also include the workflow's SDK prerequisite, persisted-name comparison and WARN
error check (the latter two have no `gate-*` id). Error findings retain WARN mode;
an execution failure still blocks. Keep the three additional local checks:
moved specifiers, admin screens, and admin build. The runner has 25 default checks
after SDK preparation. It intentionally does not reproduce dependency installation,
Actions setup/cache/summary machinery or hosted enablement. Optional route checks
retain their existing `ROUTE_COVERAGE_DIFF_BASE`/fallback behavior.
