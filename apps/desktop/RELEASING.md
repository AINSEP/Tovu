# Releasing Tovu Desktop

This doc holds names only. It never holds a secret value or an ID — not a Key ID, not an
Issuer ID, not a password, not a base64 blob. If you're about to paste one in, stop and put
the name of where it lives instead.

## Notarization credentials ALREADY EXIST (since 2026-08-29), do not create new ones

The owner set these up once, for Tovu Runner, and the same credentials cover Tovu. Do not
generate a new App Store Connect API key, a new certificate, or a new app-specific password —
find the existing one first.

- **App Store Connect API key** (preferred): the `.p8` file lives at
  `~/.appstoreconnect/private_keys/AuthKey_<KeyID>.p8`. Its Key ID, Issuer ID, and Team ID are
  recorded in a comment block in `~/.bash_profile` — read them from there, never re-type or
  guess them.
- **App-specific password** (fallback, used with an Apple ID + Team ID instead of the API key):
  the env var `TOVU_NOTARY_APPLE_PASSWORD`.
- **Developer ID Application certificate** ("Leon Aburime"): already installed in the login
  keychain.
- **CI's copies**: the GitHub Actions environment named `desktop-release` holds five secrets —
  `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` —
  populated from the credentials above. If a build ships signed but NOT notarized, the fix is
  to check which of those five secrets failed to reach the job — electron-builder skips
  notarization silently when a credential is missing (`MacTargetHelper.js:264`). That result
  means a credential problem, **not** that notarization was never set up. Do not "solve" it by
  provisioning fresh credentials.
- The Developer ID Application certificate expires 2027-02-01; renew it and replace
  `CSC_LINK`/`CSC_KEY_PASSWORD` before then.

## How a release is cut

1. Bump the version in `apps/desktop/package.json`.
2. Push a tag shaped `desktop-vX.Y.Z` — or run the release workflow by hand from the Actions
   tab (Desktop Release → Run workflow), entering the desktop tag. Manual dispatch also works from `main`.
   A desktop release never deploys the site: pushing
   `main` runs `fly-deploy.yml` and deploys tovu.dev, so push `main` first only when a site
   deploy is also authorized. Otherwise push only the tag; the draft step omits `--target` for
   an existing tag (d69e7eed4). If it still 403s ("Resource not accessible by integration"),
   create the draft locally with `gh release create --draft` from
   the run's artifacts, only after the CI `assistant-gate` and the packaged-chat check below pass.
3. Wait for the CI `assistant-gate` and three green builds (one per platform target). The gate
   packages an unsigned arm64 app on GitHub's macOS runner, starts two default `workspace-local`
   sites, and requires activation, accepted runs, each CLI's site-bound init/PID and a specific
   no-key refusal. It also checks five sites share one daemon. No model key/reply is used.
   Expected cold cost: 10–15 minutes; hard job cap: 20 minutes. This is an estimate until its
   first CI execution; the job summary records actual journey seconds. It runs only on desktop
   tags, `release/*` refs, and manual dispatches with a desktop tag. A branch push runs the gate without signing or creating a release.
4. Download the draft artifacts, check their checksums and retain the extracted-artifact
   verification results. Start a record from the [release evidence template](RELEASE-EVIDENCE.md).
   The workflow stops at a draft; it does not publish or promote the candidate.
5. Publish the candidate as a **prerelease**, explicitly excluded from Latest, using the procedure
   below. Installers for testing come from that tag's release page, never the stable download links.
6. Install those exact prerelease artifacts and record the packaged journeys and owner hand checks
   below. A green unsigned CI journey alone does not prove the signed candidate.
   Run the desktop journeys against the installed packaged candidate from the repo root:
   `TOVU_E2E_DESKTOP_APP="/path/to/Tovu.app" npm run e2e:desktop:app -- --registry`.
   This strict D1–D7 gate records the app version/bundle digest, every test attempt and the two
   exact source-only D1 exclusions in a fresh `development/test-results/registry-gates/run-*`
   directory. Retain that directory with the downloaded asset/checksums. The harness uses fresh
   user data and bundled-CLI sites. Run both Mac artifacts on their matching target machines;
   the existing `.app` resolver does not cover Windows installer acceptance. Keep the separate
   Windows checks. See [registry gate setup and evidence](../../development/e2e/REGISTRY-GATES.md).
   The development build (`npm run e2e:desktop`) has separate source evidence.
7. After owner sign-off on the evidence, promote that same prerelease to Latest as a separate step.
   The stable `releases/latest/download/<fixed name>` URLs keep serving the previous Latest during
   prerelease testing (or return 404 if there is no previous Latest).
8. The fixed asset names, unchanged release to release:
   - `Tovu-mac-arm64.dmg`
   - `Tovu-mac-x64.dmg`
   - `Tovu-windows-x64-setup.exe`
   - `SHA256SUMS.txt` (one `<sha256>  <name>` line per installer above)
   - Auto-update files (the app reads these; nobody downloads them by hand):
     `Tovu-mac-arm64.zip`, `Tovu-mac-x64.zip` (+ `.blockmap` each), `latest-mac.yml`,
     `latest.yml`, `Tovu-windows-x64-setup.exe.blockmap`

## Publish the candidate as a prerelease

Use the release repository and the exact desktop tag; the values below are placeholders. Retain
the tag's source commit, root lockfile SHA-256, build run URL and each downloaded asset's SHA-256
in the evidence record. Check the draft's complete asset set and the gate results before publishing.

```sh
GH_REPO="OWNER/REPO"
TAG="desktop-vX.Y.Z"
export GH_REPO
gh release view "$TAG" --json tagName,isDraft,isPrerelease,url
gh api "repos/$GH_REPO/releases/latest" --jq '.tag_name'
```

The candidate must still be a draft. Record the previous Latest tag from the second command;
an HTTP 404 means there is no previous Latest. Other failures must be resolved before proceeding.
Then publish only as a prerelease:

```sh
gh release edit "$TAG" --draft=false --prerelease --latest=false
gh release view "$TAG" --json tagName,isDraft,isPrerelease,url
gh api "repos/$GH_REPO/releases/latest" --jq '.tag_name'
```

Require `isDraft: false`, `isPrerelease: true` and an unchanged previous Latest (or the same 404).
Record the published prerelease URL. Do not use the release UI's default publication action or
remove the prerelease flag during testing. The workflow can refresh a draft's assets, but refuses
to replace a published release's assets. Fixes after prerelease publication need a new candidate
tag and evidence record.

## Record the candidate smoke results

Missing, failed or stale evidence blocks promotion. Changed artifact bytes require new artifact
verification and new smoke checks, including any explicitly permitted stapling repair before
publication. Keep the asset checksums beside the check results so evidence cannot silently move
between candidates. Save the completed record with the release review and link it in release notes.
Leave unexecuted checks PENDING; do not infer success from the presence of a script.

- On macOS arm64, macOS x64 and Windows x64, install from the published prerelease and record the
  app version, platform, asset checksum, check time, result and evidence link. Run from clean registry
  installs with the existing `release:inputs` guard; retain published-Jini input checks and the
  desktop suite/typecheck results from cloud. Linked Jini or a development app is not candidate proof.
- Retain `scripts/verify-package.ts` results for each extracted DMG, the NSIS installer and both Mac
  updater ZIPs, including the Electron/Chromium notice success line. Verify the Store package too
  if shipped; otherwise record why it is not shipped. Use the matching source/staging tree for the
  verifier's byte comparisons. In a disposable extracted copy, empty or remove a notice and require
  exit 1; keep the published assets intact. Aggregate third-party notices remain a separate obligation.
- From the repo root on each Mac target, run both packaged journeys using the installed candidate:

  ```sh
  TOVU_E2E_DESKTOP_APP="/path/to/Tovu.app" npm run e2e:desktop:app -- development/e2e/desktop/two-sites-assistant.desktop.ts development/e2e/desktop/shared-agent-daemon.desktop.ts
  ```

  The harness uses fresh user data and default `workspace-local` sites. Retain per-site no-key
  refusal, CLI PID/site binding, the five-site single-daemon result and cleanup results. These
  scripted no-key runs do not establish that a real chat succeeds.
  The existing packaged journey runner supports macOS only (`.app` and `PlistBuddy` in
  `development/e2e/desktop/_app-target.ts`). Windows needs equivalent manual or instrumented cloud evidence
  from the installed `.exe` until that harness is ported; do not report the Mac command as Windows proof.
- The owner creates a fresh site, runs two sites together and chats successfully in both using the
  installed prerelease. Record each site's outcome without credentials, prompts or transcripts.
- Complete the five toolbar checks: arrows/URL layout; back/forward across admin and site; Reload
  keeps history; Cmd+[ / Cmd+] on macOS (the platform equivalent on Windows); History menu present
  and Help empty. Complete the restart click-through and retain the results.

## Promote the verified prerelease to Latest

Require owner sign-off identifying the candidate tag, checksums and completed evidence record.
Recheck that the candidate is published and still a prerelease, the asset hashes match the tested
copies, and the previous Latest has not changed. If another release became Latest during testing,
stop promotion for owner review of the intended version order. Any failed required check keeps
this candidate a prerelease; record the failure and prepare a corrected candidate.

Only after those checks and sign-off:

```sh
gh release edit "$TAG" --prerelease=false --latest
gh release view "$TAG" --json tagName,isDraft,isPrerelease,url
gh api "repos/$GH_REPO/releases/latest" --jq '.tag_name'
```

Require `isDraft: false`, `isPrerelease: false` and Latest equal to the tested tag. Record the
promotion result and check that the stable fixed-name downloads and update manifests serve the
tested assets. Testers report problems as GitHub Issues with the exact asset name and version.
Publishing or promotion is an owner-authorized operation; this runbook does not perform either.

## mac-x64 built without a stapled ticket (CloudKit warning)

From 2026-10-12 the `macos-15-intel` runners mostly cannot reach `api.apple-cloudkit.com`
(actions/runner-images#14924), where `stapler` fetches the notarization ticket. On the mac-x64 row
only, a staple/validate that failed solely with that network drop (`NSURLErrorDomain Code=-1005`)
is a warning, and the artifact carries `stapler-cloudkit-degraded-x64.txt` naming what was
skipped. Notarization itself is still mandatory: the dmg needs notarytool's `"status": "Accepted"`,
the .app needs electron-builder's `notarization successful`. Stapling only embeds the ticket for
offline first launches, needs no credentials, and is the one change allowed to a CI artifact here.
Before the draft, on any Mac, in the downloaded artifacts folder:

    xcrun stapler staple Tovu-mac-x64.dmg && xcrun stapler validate Tovu-mac-x64.dmg
    spctl -a -vv -t open --context context:primary-signature Tovu-mac-x64.dmg   # source=Notarized Developer ID
    shasum -a 256 Tovu-mac-x64.dmg > Tovu-mac-x64.dmg.sha256
    cat Tovu-mac-arm64.dmg.sha256 Tovu-mac-x64.dmg.sha256 Tovu-windows-x64-setup.exe.sha256 > SHA256SUMS.txt

Only the dmg's bytes change. Leave `Tovu-mac-x64.zip` alone even if its .app is unstapled: it is
notarized, the updater installs it without quarantine (no Gatekeeper ticket check), and
`latest-mac.yml` pins the zip's sha512, so re-zipping would mean regenerating that and the blockmap.

## Auto-update

The app updates itself from this repo's GitHub releases (`electron-updater`; see
`src/main/updates/desktop-updater.ts` and `src/update-policy.ts`). It only ever sees the **latest
published** release, so:

- Stable rollout requires a **published, non-prerelease Latest** (step 7). Publishing the candidate
  as a prerelease is for explicit tester installation and must leave the previous stable release in place.
- Promoting the tested candidate to Latest makes it eligible for stable update checks (within ~4h,
  or at next launch). Verify that stable installations remain on the previous version throughout the
  prerelease phase, then find the promoted version afterwards; retain this runtime evidence.
- Every release must carry all the auto-update files above. The workflow uploads them; a release
  put together by hand without `latest-mac.yml` / `latest.yml` stops every update.
- Only publish Tovu Desktop releases on this repo. The updater follows the repo's "latest" release,
  so a release of anything else marked latest would break the update check until the next desktop
  release.
- The Microsoft Store build never self-updates (the Store does it); dev launches never check.

With several copies of the app open, only the longest-running copy downloads, and the update
installs when the LAST copy quits (installing replaces the app files the others are running from).
"Restart to update" with other copies open says so instead of restarting.

The historical web and D1–D7 source registry also has repeatable, evidence-producing commands:
`npm run e2e:registry -- web` and `npm run e2e:registry -- desktop` from the repository root.
See [registry gate setup and evidence](../../development/e2e/REGISTRY-GATES.md).
These source checks complement the packaged artifact journeys in step 6. Their first cloud
execution is still pending; adding the commands does not establish a passing release check.

## Local release-chain smoke, before the draft

After the local package and notarization steps, run the native/import and bridge handshake
smokes (Layers 1 and 2), then this Layer 3 gate on the owner's Mac with its logged-in Claude CLI:

```sh
cd apps/desktop
npm run smoke:packaged-chat -- --platform-dir release/mac-arm64
```

Choose the unpacked `mac*` directory for this machine's CPU (`release/mac` for the x64 layout).
The script takes `ADS-memory/.local-artifacts/test-lock` itself; do not wrap it in another lock.
It initializes a temporary site with the shipped CLI, launches the packaged server, redeems its
boot token, and sends one real `/api/runs` chat request using Haiku from the live Claude picker.
The server uses the shell's free-port allocator because the shipped CLI rejects `--port 0`.
This costs one model-backed run. It verifies jini connected in the init frame, a successful
delegated `site_guide` overview call, a `succeeded` durable run, the exact `DONE` reply, and
`jini bridge preflight ok` in the site's daemon log. The SQL joins
`assistant_run_attempts.attempt_base_json` (recovery baseline) with `ai_chat_messages.events_json`
and `run_status` (this attempt's live projection); a first attempt's baseline is empty.

The gate stops the server group and detached daemon/CLI descendants, verifies exit, removes the
temporary site, and releases the lock, including on failure or Ctrl-C. It prints no credentials or
transcript. Any nonzero exit blocks draft creation: **fail = no draft**. In the autonomous local
release chain, this is the `smoke` step after package/notarize and before the draft-publish stop.
Keep it local; CI runners have no logged-in Claude. This does not replace the artifact journeys
or either earlier smoke layer.

## One install (since 2026-11-29)

`apps/desktop` is a root npm workspace. Its dependencies are locked in the ROOT
`package-lock.json`; there is no `apps/desktop/package-lock.json` any more (do not restore it when
rebasing an older branch: re-apply its dependency change with `npm install <pkg> -w apps/desktop`
at the repo root instead).

- `npm install` run inside `apps/desktop` is a ROOT install. It rewrites the root `node_modules`
  and unlinks a linked Jini (run `npm run link:jini` again afterwards).
- After pulling this change, delete the old desktop install once: `rm -rf apps/desktop/node_modules`
  and run `npm install` at the root. The `single-jini` desktop gate fails while a second copy of
  any `@jini-ai/*` package exists and names the stale paths.
- electron is pinned EXACTLY in `apps/desktop/package.json`: electron-builder cannot read a
  hoisted electron's version and refuses a range ("version is not fixed").
- The bundled npm (the pinned `npm` devDependency, staged into `Resources/npm`) is hoisted to the
  root `node_modules/.bin/npm` and `npx`, so every root `npm run` script that shells out to `npm`
  runs that pinned version instead of the system npm. Staging checks the staged copy equals the
  pinned version.
- Website-only installs (Dockerfile, ci.yml and the other website workflows) run
  `development/scripts/install-without-desktop.mjs`, which keeps electron, electron-builder and
  node-pty out of the server image. `npm ci --workspace` filters are not enough: desktop packages
  still arrive through optional-peer edges.
- To prove a release candidate without creating a draft, run the release workflow with
  `build_only=true` and the current `desktop-vX.Y.Z` tag (the version in `package.json`): every
  build row, the checksums and the merged Mac manifest are checked, and nothing is published.

## Corrupt-build warning

A build made while the working tree kept changing during packaging can produce a `.dmg` that is
signed, reports exit 0, and still contains a corrupt `app.asar`. This happened once — the
incident produced a local `release/DO-NOT-SHIP-CORRUPT.txt` marker and is written up in
`ADS-memory/reports/2026-09-12-packaging-asar-corruption.md`.

Never ship an artifact that `apps/desktop/scripts/verify-package.ts` did not pass. CI runs that
check twice: once against the unpacked build, and once against the contents extracted back out
of the shipped `.dmg`/`.exe`. Never ship an old local `release/*` file by hand, signed or not —
if `verify-package.ts` hasn't just passed against it, it isn't a candidate.

The verifier requires both `licenses/LICENSE.electron.txt` and `licenses/LICENSES.chromium.html`
beside the checked `app.asar`, including when `--asar` points into an extracted installer or update
zip. Each must be a nonempty regular file. It also checks every macOS bundle and Windows resources
directory discovered under `release/`; a good unpacked copy cannot hide notices lost from the
extracted copy. A refusal lists the affected notice paths. Re-run staging and packaging, then verify
the extracted artifacts again. This check covers the Electron/Chromium notices; it does not generate
an aggregate notice for other bundled dependencies.

## Releases come from CI only

Nothing is packaged or uploaded by hand from a dev machine, and no vendor CLIs get installed on
the owner's machine to make that possible.
