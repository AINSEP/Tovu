# T56: standalone lightbox attribution

## Acceptance contract

The shipped `tovu-starter` theme and its reset source must carry the full upstream
MIT copyright and permission notice beside `scripts/vendor/lightbox.js`. Their
theme notices and the root `NOTICE` must point to that text and an immutable
upstream source. Adding attribution must preserve every byte of the upstream
script body and all existing Tovu provenance comments. No live site is updated.

This is a fixed vendored asset correction. It adds no discovery framework or
runtime dependency; reusable dependency collection remains a Jini responsibility.
Repository asset regression tests use the neighbouring `node:test` pattern and
read committed files offline. The existing shipped-original drift canary checks
that the reset source matches production generation.

## Upstream reconciliation (2026-11-30)

The deployed `https://kuinetic.com/lightbox.js` could not be fetched in this job.
The authoritative repository history provides the same standalone demo script:

- Revision: `c6c3c3dceffd830b71158737a00ab484f989c71d` (2026-09-23).
- Source: <https://github.com/AINSEP/kuinetic/blob/c6c3c3dceffd830b71158737a00ab484f989c71d/demo/lightbox.js>.
- Source Git blob SHA-1: `29850039963fddfee863b10ebd80110ae86d8a4f`.
- Licence: <https://github.com/AINSEP/kuinetic/blob/c6c3c3dceffd830b71158737a00ab484f989c71d/LICENSE>.
- Licence Git blob SHA-1: `0ff365391ac5b9fd58b988f02eb551114765ac87`.

A direct diff against that source showed only Tovu's four leading vendoring
comment lines. The upstream root MIT licence names `Copyright (c) 2026 AINSEP`;
the permission and disclaimer text is copied verbatim to `lightbox-LICENSE.txt`.
This attribution follows the matched repository source, not an assumption that
the current animation bundle's licence covers an unrelated download.

Upstream removed `demo/lightbox.js` in commit
`269f7076e485151b88d451c545ace880c53f71b6` on 2026-09-29, replacing its demos with
library presets. Pin the historical source rather than linking to `main`.

## Cloud acceptance

Run `lightbox-attribution.test.ts` and the existing
`shipped-theme-original-drift.canary.test.ts` with the website test runner.
Inspect a newly distributed starter theme and a reset copy for the sibling
licence. This change makes no claim about registry dependency attribution or
published desktop release notices.
