# T30 portable visual capture contract

The capture runner uses the existing journeys config and fixtures. It must run on
Linux amd64 with the lockfile's Playwright version, Chromium, en-US, UTC, light
color scheme, device scale 1 and reduced motion. It accepts only the official
Playwright Noble image with an explicit SHA-256 digest. The image pins the browser,
OS and system fonts; captures record that identity and a content hash of the actual
font files. Theme tests additionally require their vendored Geist faces to load.

The checkout is mounted read-only. A disposable container workspace owns Linux
dependencies and build output; only reports and evidence return to a new host
artifact directory. The runner never updates screenshot baselines. Baseline
review/approval and a real browser run remain cloud work.

Pattern: repository-specific process adapter under `development/scripts`, with
pure command/policy functions and injected process execution for unit tests. No
product runtime, shared package, CI workflow or coverage gate changes are needed.

Acceptance tests are in `development/scripts/__tests__/visual-capture.test.mjs`.
Run them in cloud with `npm run test:visual:runner`.

In cloud, resolve and retain the official `v1.61.1-noble` image's digest, then run:

```sh
npm run test:visual:capture -- 'mcr.microsoft.com/playwright:v1.61.1-noble@sha256:<64 hex digits>'
```

Use that same full reference for every comparison in a baseline cohort. The runner
deliberately has no mutable-tag default: this checkout could not reach the registry
to verify a digest. A new digest starts a new environment cohort and requires review.
Docker and registry access are required. The image must provide Node >=24, fontconfig
and Chromium matching Playwright 1.61.1; preflight refuses incompatible runtimes.
`npm ci` uses the three existing lockfiles inside the disposable workspace. No host
`node_modules`, owner sites, `.env` files or prior run results are copied.
Checked-in screenshot baselines are retained for comparison.

The runner selects the current theme visual pins plus attachment preview evidence.
Existing snapshots are read for comparison; any missing/stale baseline fails and
produces evidence for review. Its printed output directory contains `capture.json`,
Playwright HTML report and test results even on a nonzero test exit. Each newly
attached evidence JSON also includes the capture identity. Source revision and dirty
state are recorded, so an uncommitted candidate is never presented as the clean HEAD.

The AW-2 non-post fixture uses the real Pages create, HTML write, publish and read
routes. It verifies the saved kind/format and unset template choice, then drives the public slug at
1280, 1920 and 2560 pixels. `pages-default.html` is the current name of the old
`page-shell.html`; the test requires that shell's rendered `data-toolname` marker,
visible fixture content, the real page title, nonzero column width, balanced gutters
and no horizontal overflow. It attaches evidence without creating another baseline.

Attachment evidence also covers gallery buttons and arrow keys with two images whose
left/right pixel colors are reversed, plus a UTF-8 text preview and an opaque file's
honest metadata at phone width. All use the real picker/upload pipeline without a
model turn. Sent-message persistence and reopening after reload remain a later slice;
the current Jini preview contract intentionally falls back to metadata when its
session-only byte cache is gone.
