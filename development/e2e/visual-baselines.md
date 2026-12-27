# Visual baseline reproduction

Use the same Linux amd64 renderer from macOS and Linux for source-based screenshot checks. The runner pins Ubuntu, system fonts and Chromium through a Playwright 1.61.1 image digest. Update the digest and expected version when upgrading the Playwright lockfile.

Run from a clean disposable checkout. Docker Desktop on Apple Silicon needs amd64 emulation. The runner installs Linux dependencies from the repository and browser app lockfiles in temporary mounts. Screenshots and reports are written to the checkout by the invoking user.

```sh
bash development/e2e/visual-baselines.sh check mobile
bash development/e2e/visual-baselines.sh check themes
```

Use `seed` to generate missing Linux references. Inspect the new screenshots alongside the existing macOS references and repeat with `check` before committing. Use `refresh` for intentional visual changes and review the resulting image diffs. CI can use the same `check` commands once the corresponding Linux references are checked in.

Keep the packaged Electron suite on its native host because it exercises the installed application.

## Current verification

Mobile and theme discovery lists 69 and 15 cases respectively. The full admin matrix has a separate discovery blocker: its static panel reader rejects the release-gated and redirect-alias spreads in the registry. The runner accepts `check admin` for that suite once the reader handles those declarations.

Linux reference images need a successful run of the pinned container. The registry returned an HTTP 403 during the workspace image pull.
