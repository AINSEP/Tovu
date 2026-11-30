# T32: tracked-source cloud inventory slice

The cloud report currently adds missing desktop area files but uses LCOV itself as the
denominator everywhere else. A never-loaded website, site-chat, contracts, SDK or tooling
file can disappear. This slice makes Git's tracked source list own the report denominator.

Acceptance contract:

- Inventory website, admin, desktop (`src` and `bin`), site-chat, contracts, SDK,
  development scripts/ESLint rules, root scripts, and bundled agent-plugin source.
- List tracked files through a read-only injected port, scoped to those directories.
  Ignore untracked build output and LCOV records outside the census.
- Exclude tests, fixtures, declarations, build output and vendor source by path, keeping
  each excluded source path and reason visible. Keep runtime generated source, barrels,
  and potentially type-only `.ts` files visible until individually adjudicated.
- Retain every eligible file even without LCOV. Such files are unresolved gaps, with
  unknown counters, rather than invented executable counts or perfect empty axes.
- Preserve runner ownership and complementary-hit merging. A zero-hit include record is
  measured; it is different from a file absent from LCOV.
- Write existing Markdown artifacts plus a complete JSON inventory (including perfect
  files), scope totals, exclusions, ignored records, and expected shard outcomes.
- Expected shards come from the supplied layout, including missing artifacts; never
  claim completion when any expected shard is missing, red, or has empty coverage.

Architecture: extend the existing Tovu cloud-report adapter, reusing its desktop LCOV
helpers. Put Tovu's path ownership/census policy in a sibling module. Inject only Git
discovery; report artifact integration tests use real temporary directories. No new
generic parser, gate, threshold, package, workflow, or product runtime is required.

Cloud execution, collecting failure diagnostics and evidence-based classification into
product bugs / fixture drift / environment failures remain later slices. Exit status alone
cannot establish those categories. This slice runs no tests or cloud jobs locally.

Cloud handoff (run from the repository root at the exact measured commit):

```sh
node --import tsx --test development/scripts/__tests__/coverage-report-inventory.test.ts development/scripts/__tests__/coverage-report.test.ts
node --import tsx development/scripts/coverage-report.ts coverage-inputs root:8,admin:1,desktop-node:1,desktop-tsx:1 coverage-output
```

Each downloaded artifact directory must be named `raw-coverage-<suite>-<1-based index>`
and contain `status.txt` (the actual test-step outcome) and `lcov.info` when available.
The layout argument describes the actual run, not a target count. The existing on-demand
workflow uses `root:32,admin:8,desktop-node:4,desktop-tsx:4`; use that layout for its
artifacts. Root's current test list includes website, site-chat, packages and tooling.
Do not pretend a 32-shard run was an eight-shard run or combine artifacts from different
commits. The eight-shard cloud execution remains pending.

Retain all of `coverage-output/`, including `coverage-inventory.json`. The unchanged
workflow currently uploads only its two Markdown files; a cloud operator must separately
retain the JSON or regenerate it against the same ref and raw artifacts. No workflow
change is included because this dispatch forbids workflow edits.

In JSON, `complete` means all supplied expected shards reported success with a completed
LCOV record and no truncation warnings. It does not mean every source file ran, that
coverage is sufficient, or that the existing LCOV parser validated every counter. Review
`files[].status`, `areas[].absent`, `excluded`, and `ignoredCoverage` independently.
Absent records carry null counters; do not sum fabricated zeros into an executable-line
denominator. Markdown keeps the existing conservative 0% gap display for those files.

For triage, retain test names, source locations and runner diagnostics with each fresh
failure. Establish an environment cause from missing service/binary/resource evidence;
establish fixture drift by comparing the fixture contract with the real dependency;
report product bugs only after reproducing against the real wiring. Keep unresolved
failures unclassified until evidence supports a category. None of those classifications
can be inferred from `status.txt` or coverage gaps.

## Round 2 contract: root and desktop failure evidence

Before implementation, the next bounded slice is specified as follows:

- Keep the canonical root test list and both desktop passes. Add a TAP reporter beside
  LCOV and live dot output; keep full TAP diagnostics rather than parsing names into a
  lossy list or guessing a failure category.
- Stream child-process stderr to `runner-stderr.txt` in the LCOV directory without a
  buffered-output limit. Retain `runner-result.json` with suite/shard, Node/platform,
  start/completion state, actual exit status, signal and spawn error code. Never serialize
  environment variables or error messages that may contain credentials.
- Initialize evidence before preparing the command. A killed parent leaves an unfinished
  record. Clear only this adapter's prior LCOV/TAP/stderr/result files before each attempt
  so retries cannot inherit old failures or old coverage.
- Inject the child-process boundary for node:test contracts; use real temporary files.
  Preserve failure exit codes and partial LCOV. A signal/spawn failure returns nonzero.
- The report lists availability and byte counts for the three fixed evidence files for
  every expected shard, including missing shards. Missing evidence is explicit. Include
  that index in both Markdown reports and the JSON inventory; do not infer blame from it.
- The existing raw root/desktop artifact directory upload already retains these siblings.
  Admin still uses its separate Vitest command and needs a later authorized integration.

Architecture: extend the existing Tovu runner adapter and add only its fixed artifact
index. No generic TAP parser, classifier or process framework is introduced. Existing
coverage completeness keeps its round 1 meaning; diagnostic presence is not completeness
or completed triage. Service/binary checks, pre-run setup logs and per-failure adjudication
remain cloud work. No workflow, baseline, threshold or coverage configuration changes.

Round 2 cloud handoff (commands are documented here, not executed by this job):

```sh
node --import tsx --test development/scripts/__tests__/coverage-report-evidence.test.ts development/scripts/__tests__/coverage-report.test.ts development/scripts/__tests__/coverage-report-inventory.test.ts
```

The existing root/desktop runner CLI now writes these siblings in the directory containing
its LCOV destination. Use a separate directory for each suite/shard/attempt. A retry in the
same directory replaces this adapter's four files; retain earlier attempts elsewhere first.
Dot output stays live on stdout; child stderr is retained in `runner-stderr.txt` rather than
echoed live. `completed: true` in `runner-result.json` means the child returned to the
adapter, including signal/spawn errors; it does not prove that tests or TAP completed.
Preparation errors and parent termination can leave `completed: false`; inspect the job
log to distinguish them. Only Node/platform/architecture versions are captured so far;
the record is not commit provenance and the report does not parse or validate it.

Both Markdown reports now index all three diagnostic files with byte counts or `missing`,
so the existing Markdown upload retains their availability even though it still omits
JSON. The index references the separate raw artifact directories; it does not embed or
copy diagnostics into the merged report. The unchanged raw directory upload includes the
new siblings for root/desktop. Admin, legacy artifacts and setup failures expose missing
diagnostics. Empty stderr is a valid present file, not proof of an environment failure.
Retain raw test logs with the same access controls as other CI diagnostics: test output
may contain sensitive values even though the process-result sidecar omits environment
values and error messages. Validate uploader behavior and real TAP output in cloud.

## Round 3 contract: admin failure evidence

- Extend the existing runner with `admin`, using `npm run test --` in `apps/admin`.
  Its existing Vitest configuration owns test discovery, coverage sources, thresholds
  and report-on-failure behavior. Forward the shard and reports directory without
  introducing another test list or changing configuration.
- Keep the default live reporter and retain the built-in JSON reporter verbatim in
  `test-results.json`, alongside partial `lcov.info`, stderr and the process result.
  Disable Vitest's directory cleanup for this invocation: the adapter already removes
  its own prior files, and Vitest must not delete the initialized result or open stderr.
- Require the admin LCOV basename `lcov.info` (Vitest's fixed output name). Reject a
  different basename before touching existing artifacts; never report a custom LCOV
  destination that Vitest cannot produce.
- Reuse root/desktop's outcome, signal/spawn-error and retry semantics. Clear either
  reporter's prior file on retry but leave unrelated setup evidence alone.
- Index JSON for admin and TAP for root/desktop in Markdown and JSON reports. Keep
  absent/empty diagnostics distinct and failure classification unresolved. Evidence
  availability does not change coverage completeness.

Architecture: this is a Tovu suite adapter extension with the existing injected process
boundary, not a generic Vitest framework. Contract tests use real temporary files and
injected children. No app, dependency, workflow or coverage-policy changes are required.
The pre-install evidence contract follows below; actual service/binary checks remain
deferred.

## Round 3 contract: pre-install setup evidence

- Provide a dependency-free `.mjs` entry point that wraps one whole coverage setup
  attempt before `tsx` or any dependency exists. The caller supplies the existing
  setup command and argv; do not maintain a second installation/provisioning list.
- Stream stdout and stderr to separate files without a buffering limit. Initialize
  `setup-result.json` before spawning; finalize actual exit status, signal and spawn
  error code. Propagate failure. Omit command arguments, environment values and error
  messages from the sidecar; raw logs keep their original contents.
- Capture Node/platform/architecture, available CPU count, memory and filesystem
  capacity in `setup-resources.json`. These are a setup-start snapshot, not peak usage
  measurements, binary checks or evidence that a service is healthy.
- Starting setup replaces only the adapter's fixed setup and test files (including
  `lcov.info` and the old `status.txt`), preventing a failed retry from inheriting a
  prior passing test attempt. The cloud operator must record the fresh test-step
  outcome in `status.txt` afterwards, even when setup fails and tests are skipped.
  Run the wrapper once per attempt, before tests, in a dedicated directory. Do not
  call it separately for successive setup steps, or earlier setup logs would be lost.
- Index setup files separately in report JSON and together with test evidence in both
  Markdown reports. Never derive a test outcome or a failure classification from them.

Architecture: a Tovu coverage-artifact adapter using native Node only and an injected
child boundary. Share the fixed artifact names between setup, test runner and index;
no general process library or automatic environment classifier is introduced. Workflow
integration, actual binary/service checks and fresh measurements remain cloud work.

Round 3 cloud handoff (these commands were **not run** by the implementer):

```sh
node --import tsx --test development/scripts/__tests__/coverage-report-admin-evidence.test.ts development/scripts/__tests__/coverage-report-setup-evidence.test.ts development/scripts/__tests__/coverage-report-evidence.test.ts development/scripts/__tests__/coverage-report.test.ts development/scripts/__tests__/coverage-report-inventory.test.ts
node --import tsx development/scripts/coverage-report-runner.ts admin 1/8 coverage-shard/lcov.info
```

The admin adapter keeps the workflow's two-worker limit. Its flags use Vitest's
[versioned CLI contract](https://github.com/vitest-dev/vitest/blob/v4.1.10/packages/vitest/src/node/cli/cli-config.ts),
including reporter-specific `outputFile` and `coverage.clean`. Validate with the
installed version in cloud: configuration/plugin startup failures can occur before
Vitest writes JSON. The process/stderr evidence must still survive those failures.

Before any dependency install, wrap **one whole existing setup command**:

```sh
node development/scripts/coverage-report-setup.mjs root 1/8 coverage-shard -- bash -e -c 'node development/scripts/install-without-desktop.mjs ci
npm run build --workspace=packages/sdk
npm ci --prefix apps/site-chat'
```

This example covers dependency setup only. The cloud operator must include that
suite's real browser/service/binary provisioning steps as well, keeping failure
propagation (`bash -e` and `pipefail` if pipelines are used). Do not replace existing
setup with this partial example. The recorder does not infer commands, provision
services, inspect credentials, or classify failures. It forwards inherited environment
and command arguments only to the child and does not serialize them in the sidecar.

Setup stdout and stderr go to the raw artifact files, rather than live job output.
Upload the entire directory even when setup fails. If checkout or Node setup fails
before this recorder can start, only the cloud job log can supply that evidence.
`setup-result.json` has the same `completed` meaning as the test runner's result:
the child returned, not proof that its script performed all intended setup steps.
`setup-resources.json` records setup-start host memory/CPU/disk availability, not
cgroup limits, peak utilization or resources at test failure; unavailable filesystem
statistics carry null values plus a system error code. No hostname or environment
dump is captured. Raw output may still contain credentials and requires CI-log access
controls. Keep every suite/shard/attempt in its own directory; preserve older attempts
before retrying. Tests preserve setup files, and LCOV cannot use their reserved names.

The existing workflow is unchanged: it does not invoke the new admin adapter or setup
recorder yet. Its full-directory raw upload can retain these files after authorized
integration. Both Markdown reports index setup availability; JSON adds
`shards[].setupEvidence` without changing coverage completeness. No mixed-run or
commit/dependency provenance validation is claimed.
