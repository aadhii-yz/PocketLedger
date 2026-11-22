#!/usr/bin/env bash
# Delete the local Durable Object SQLite state so the snapshot can be imported
# again from scratch.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PERSIST_TO="${PERSIST_TO:-$ROOT/temp/phase1/wrangler}"

rm -rf "$PERSIST_TO"
echo "removed $PERSIST_TO"
