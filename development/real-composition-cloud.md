# Website real-composition cloud runs (T33)

Run from a prepared Tovu checkout with Node 24 or newer and the installed, matching Jini packages.
The runner uses the same composed-bundle preload as `npm test`; it does not install or build anything.
It runs real SQLite/PGlite composition suites and opens loopback servers. Browser and desktop
journeys remain T34 work.

First run the harness tests in cloud:

```sh
node --import tsx --test development/scripts/__tests__/real-composition-registry.test.ts
```

List a domain without booting a site, then execute it:

```sh
node --import tsx development/scripts/run-real-composition-tests.ts boot --list
node --import tsx development/scripts/run-real-composition-tests.ts boot
```

| Domain | Registry files | Coverage area |
| --- | ---: | --- |
| `auth-rbac` | 5 | Logout, grants, users, member magic links, sealed credentials |
| `content-cms` | 11 | Trash, change sets, redirects, collections, menus, pages, media, terms, comments, forms, widgets |
| `db-recovery` | 3 | Gated mutations, content transfer, restore points |
| `plugins` | 1 | Real plugin installation, activation, rendering and conflicts |
| `settings-export` | 3 | Settings, theme activation, static export |
| `boot` | 2 | PGlite ownership and site reboot persistence, including SQLite chat placement |
| `concurrency` | 1 | Concurrent saves and database timeline validation |

Use `all` to run every domain sequentially; a failing domain does not prevent the next domain
from running. Each invocation launches Node's test runner with one file at a time and the full
selected file list, without name filters. A 20-minute Node test timeout bounds stalled tests.

Results land in the existing ignored artifact tree:

```text
test-results/real-composition/<domain>/tests.tap
test-results/real-composition/<domain>/result.json
```

The manifest records the exact files, start/end times, exit code, signal and TAP test count.
Old TAP is removed and the manifest changes to `running` before registry validation or launch.
An interrupted run may leave `running`; treat that as incomplete. A domain passes only with exit 0,
complete nonzero TAP totals, and no failed, cancelled, skipped or todo tests. Upload both files plus
the cloud process log and source revision. A domain that has not been invoked retains its previous
artifacts, so match manifest timestamps to the cloud run being reviewed.

Registry selection fails on missing files, unclassified entries or authored `.unrun` suites absent
from the registry. Register and classify new suites in `real-composition-registry.ts` before running.

Do not count authored tests or a list-only command as execution. Review each red as a product bug,
fixture drift or environment failure before changing assertions. Append execution evidence to
`UNRUN-TESTS.md` only after cloud has actually run the suite; preserve its historical entries.
