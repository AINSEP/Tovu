# Tovu Desktop candidate release evidence

Copy this form for each candidate and attach the completed record to its release review. Link it
from the release notes. This file is a blank template, not evidence that a release passed.
Use PASS / FAIL / PENDING with a check time and evidence link; all required checks start PENDING.
Use N/A with a reason only for an unshipped Store package or previous-stable-only checks when
there is no previous Latest.
Missing, failed or stale evidence blocks promotion. Changed artifact bytes require new artifact
verification and new smoke checks. Never carry results forward to a different tag or checksum.
Record outcomes and redacted logs, never credentials, chat prompts, transcripts or personal site data.

## Candidate identity

| Field | Value |
| --- | --- |
| Candidate tag | PENDING |
| Source commit | PENDING |
| Root lockfile SHA-256 | PENDING |
| Build run URL | PENDING |
| Previous Latest tag (or confirmed absent/404) | PENDING |
| Published prerelease URL | PENDING |
| Publication state: isDraft=false, isPrerelease=true | PENDING |
| Latest unchanged after prerelease publication | PENDING |

## Installed artifacts and extracted resources

Record one line per installer, updater ZIP, and Store artifact if shipped. Add rows as needed.
Every result needs its check time and evidence link; each installed app must identify its version.
Builds must use the registry dependencies from the recorded lockfile, with no linked Jini.

| Target | Asset name | Asset SHA-256 | Installed version | Published Jini install / release:inputs | Extracted notices / verify-package | Disposable missing-notice refusal (exit 1) | Evidence / time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| macOS arm64 | Tovu-mac-arm64.dmg | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| macOS arm64 | Tovu-mac-arm64.zip | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| macOS x64 | Tovu-mac-x64.dmg | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| macOS x64 | Tovu-mac-x64.zip | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| Windows x64 | Tovu-windows-x64-setup.exe | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |
| Store package | Tovu-windows-x64-store.appx | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |

| Build check | Result / evidence / time |
| --- | --- |
| assistant-gate and all three release build rows | PENDING |
| Desktop suite, including verify-package-cli tests | PENDING |
| Desktop typecheck | PENDING |
| SHA256SUMS.txt and all expected installer/update assets present | PENDING |
| Both Mac ZIPs in latest-mac.yml; Windows installer in latest.yml | PENDING |

## Packaged journeys on the exact candidate

Keep no-key refusal and CLI PID/site binding evidence for every site, the single-daemon sample
for five sites, and cleanup results. Use the installed candidate, fresh user data and default
workspace-local IDs. These runs do not replace the owner's real chats.
The two no-key journeys still support macOS only. The target resolver now accepts installed
Windows `Tovu.exe` and logs its archived desktop version and payload path, with isolated scratch
profile locations. Record that preflight separately: it does not prove CLI execution, site/PID
binding or cleanup. For Windows, record equivalent manual or instrumented cloud evidence and
its method; leave automated coverage PENDING until the no-key launcher and process witness are ported.

| Target / installed asset checksum | Two-site journey | Five-site journey | Cleanup | Evidence / time |
| --- | --- | --- | --- | --- |
| macOS arm64 / PENDING | PENDING | PENDING | PENDING | PENDING |
| macOS x64 / PENDING | PENDING | PENDING | PENDING | PENDING |
| Windows x64 / PENDING | PENDING | PENDING | PENDING | PENDING |

## Owner smoke and decision

Record the target, installed version and asset checksum with each hand-check result. Add target
rows as needed; keep the platform checks in the release guide for all three release targets.

| Check | Result / target / checksum / evidence / time |
| --- | --- |
| Fresh site created from the installed prerelease | PENDING |
| Two sites running together | PENDING |
| Chat in both sites: successful real reply in each | PENDING |
| Toolbar: arrows and URL layout | PENDING |
| Toolbar: back/forward across admin and site | PENDING |
| Toolbar: Reload keeps history | PENDING |
| Toolbar: Cmd+[ / Cmd+] or Windows equivalent | PENDING |
| Toolbar: History menu present and Help empty | PENDING |
| Restart click-through | PENDING |
| Stable install stays on previous version while candidate is prerelease | PENDING |
| Owner sign-off: candidate tag, checksums, evidence record and time | PENDING |

## Promotion result

Complete the candidate sections and pre-promotion checks before the separate promotion command
in RELEASING.md. Complete the promotion and stable-download/update results after that command.
Leave the candidate a prerelease if any required evidence is missing or failed. A different Latest
requires owner review of version order before promotion.

| Check | Result / evidence / time |
| --- | --- |
| All required candidate checks PASS; any permitted N/A explained | PENDING |
| Candidate still published as prerelease; tested asset hashes unchanged | PENDING |
| Previous Latest unchanged immediately before promotion | PENDING |
| Owner sign-off matches this candidate and evidence | PENDING |
| Promotion result: published, isPrerelease=false, Latest equals candidate tag | PENDING |
| Stable downloads and update manifests match tested assets | PENDING |
| Stable installed app discovers the promoted version | PENDING |

Failures / unresolved blockers: PENDING. Record NONE only after completing every required check.
