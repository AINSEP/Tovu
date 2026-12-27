#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
mode="${1:-check}"
suite="${2:-mobile}"

case "$mode" in
  check) update=none ;;
  seed) update=missing ;;
  refresh) update=changed ;;
  *) printf 'Usage: bash %s [check|seed|refresh] [mobile|admin|themes]\n' "$0" >&2; exit 2 ;;
esac

case "$suite" in
  mobile) playwright_args=(-c development/playwright.mobile-visual.config.ts) ;;
  admin) playwright_args=(-c development/playwright.journeys.config.ts admin-visual.pins.journey.ts) ;;
  themes) playwright_args=(-c development/playwright.journeys.config.ts themes.pins.journey.ts --project=chromium --grep 'Bug pin: theme-visual') ;;
  *) printf 'Unknown visual suite: %s\n' "$suite" >&2; exit 2 ;;
esac

# Keep host modules out of the renderer and preserve ownership of its output.
modules="$(mktemp -d "$repo_root/.visual-deps.XXXXXXXX")"
trap 'rm -rf -- "$modules"' EXIT
mkdir "$modules/root" "$modules/admin" "$modules/client"

# This amd64 image contains the fonts and browsers for Playwright 1.61.1.
image=mcr.microsoft.com/playwright@sha256:cf0daee9b994042e011bc29f20cdff1a9f682a039b43fcd738f7d8a9d3bcd9d6
docker run --rm --platform linux/amd64 --init --shm-size=1g \
  --user "$(id -u):$(id -g)" --env CI --env npm_config_cache=/tmp/visual-npm-cache \
  --mount "type=bind,source=$repo_root,target=/repo" \
  --mount "type=bind,source=$modules/root,target=/repo/node_modules" \
  --mount "type=bind,source=$modules/admin,target=/repo/apps/admin/node_modules" \
  --mount "type=bind,source=$modules/client,target=/repo/apps/site-chat/node_modules" \
  --workdir /repo "$image" bash -ec '
    npm ci
    npm run build --workspace=packages/sdk
    npm ci --prefix apps/admin
    npm ci --prefix apps/site-chat
    test "$(node -p "require(\"@playwright/test/package.json\").version")" = 1.61.1
    exec npx --no-install playwright test "$@"
  ' visual-baselines "${playwright_args[@]}" "--update-snapshots=$update"
