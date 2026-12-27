# Visual baseline reproduction

Use the same Linux amd64 renderer on macOS and Linux for the mobile admin suite. The image below pins Ubuntu, system fonts and the Playwright browser binaries. Its Playwright version is 1.61.1, matching the lockfile. Update the image digest and Playwright lockfile together when upgrading.

Run from a clean disposable checkout at the repository root. Docker Desktop on Apple Silicon needs amd64 emulation. The checkout is writable so Playwright can write reports and snapshots, and the anonymous dependency volume keeps host native modules out of the runner.

```sh
docker run --rm --platform linux/amd64 --init --shm-size=1g \
  --mount "type=bind,source=$PWD,target=/repo" \
  --volume /repo/node_modules --workdir /repo \
  mcr.microsoft.com/playwright@sha256:cf0daee9b994042e011bc29f20cdff1a9f682a039b43fcd738f7d8a9d3bcd9d6 \
  bash -ec 'npm ci && npx --no-install playwright test -c development/playwright.mobile-visual.config.ts --update-snapshots=missing'
```

The first run creates Linux references alongside the historical macOS references. Inspect the new images and repeat with `--update-snapshots=none` to check them before committing. Use the same command and digest for CI comparisons. To accept an intentional UI change, review the differences and regenerate the affected tests on the pinned renderer. Keep the packaged Electron suite on its native host because it exercises the installed application.
