#!/usr/bin/env bash
# Codex Cloud setup for environment "Tovu Build": install website-only deps and Chromium. No model login, no API key.
set -euo pipefail
node development/scripts/install-without-desktop.mjs ci
npm run build --workspace=packages/sdk
npm ci --prefix apps/admin
npx --no-install playwright install --with-deps --only-shell chromium
