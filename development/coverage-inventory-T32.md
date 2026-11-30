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
