#!/bin/sh
set -eu

# The server resolves site files relative to the extracted bundle.
cd "$(dirname "$0")"
exec ./runtime/bin/node ./development/scripts/start.mjs
