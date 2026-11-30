#!/usr/bin/env bash
# One setup entrypoint for host and cloud checkouts; Node selection stays with the caller.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
bash development/scripts/check-node-version.sh

# Preserve npm run setup's existing sequence and stop before using an incomplete install.
npm install
npm run admin:install
npm run admin:build
