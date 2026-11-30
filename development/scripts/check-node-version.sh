#!/usr/bin/env bash
# Keep setup and local gate evidence on the same Node major as CI, before npm can do work.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1

if [[ ! -f .node-version || ! -r .node-version || ! -f .nvmrc || ! -r .nvmrc ]]; then
  echo "Node version selectors are missing or unreadable. Restore .node-version and .nvmrc from this checkout." >&2
  exit 1
fi

required_major=$(<.node-version)
nvm_major=$(<.nvmrc)
# Read version files as data: sourcing them would execute checkout-controlled shell code.
if [[ ! "$required_major" =~ ^[0-9]+$ || "$required_major" != "$nvm_major" ]]; then
  echo "Node version selectors must contain the same numeric major. Restore .node-version and .nvmrc from this checkout." >&2
  exit 1
fi

guidance="Select Node $required_major using your version manager (nvm: nvm install && nvm use from the repo root), then retry."
if ! node_version=$(node --version 2>/dev/null); then
  echo "Node $required_major preflight could not run node --version. $guidance" >&2
  exit 1
fi

# Match a stable version in full; another major or a prerelease cannot prove CI parity.
if [[ ! "$node_version" =~ ^v${required_major}\.[0-9]+\.[0-9]+$ ]]; then
  echo "Node $required_major is required for setup and local gates; the active node is not a stable Node $required_major release. $guidance" >&2
  exit 1
fi
