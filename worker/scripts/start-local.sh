#!/usr/bin/env bash
# Start the Worker locally with a disposable Durable Object SQLite database.
# Usage: worker/scripts/start-local.sh [wrangler dev args...]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT/worker"

if [[ ! -f .dev.vars ]]; then
  cp .dev.vars.example .dev.vars
fi

PERSIST_TO="${PERSIST_TO:-$ROOT/temp/phase1/wrangler}"
PORT="${PORT:-8787}"
mkdir -p "$PERSIST_TO"

exec npx wrangler dev --port "$PORT" --persist-to "$PERSIST_TO" "$@"
