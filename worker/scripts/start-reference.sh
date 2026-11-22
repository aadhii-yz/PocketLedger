#!/usr/bin/env bash
# Start the unmodified Go/PocketBase backend against a disposable copy of the
# 2026-11-22 snapshot, then seed deterministic test accounts.
#
# Usage: worker/scripts/start-reference.sh [--fresh]
#   --fresh  throw away temp/phase0/pb_data and re-copy temp/testDB first
#
# Environment:
#   PORT=18090                 HTTP port
#   REFERENCE_BIN=/tmp/pocketledger-reference
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUNTIME="$ROOT/temp/phase0"
DATA_DIR="$RUNTIME/pb_data"
FIXTURE="$ROOT/temp/testDB"
PORT="${PORT:-18090}"
BIN="${REFERENCE_BIN:-/tmp/pocketledger-reference}"
FRESH=0

for arg in "$@"; do
  case "$arg" in
    --fresh) FRESH=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

if [[ ! -f "$FIXTURE/data.db" ]]; then
  echo "missing fixture $FIXTURE/data.db" >&2
  exit 1
fi

if [[ "$FRESH" == "1" ]]; then
  rm -rf "$DATA_DIR"
fi

if [[ ! -f "$DATA_DIR/data.db" ]]; then
  echo "seeding $DATA_DIR from $FIXTURE"
  mkdir -p "$DATA_DIR"
  cp "$FIXTURE/data.db" "$DATA_DIR/data.db"
  cp "$FIXTURE/auxiliary.db" "$DATA_DIR/auxiliary.db"
fi

if [[ ! -x "$BIN" ]]; then
  echo "building reference backend to $BIN"
  (cd "$ROOT/backend" && go build -ldflags="-s -w" -o "$BIN" .)
fi

# Superusers live in _superusers, separate from app users. The seed script uses
# this account only to create deterministic test users; the frontend never sees it.
SUPER_EMAIL="${SUPER_EMAIL:-super@pocketledger.test}"
SUPER_PASS="${SUPER_PASS:-super-pass-123}"
"$BIN" superuser upsert "$SUPER_EMAIL" "$SUPER_PASS" --dir "$DATA_DIR" >/dev/null

echo "starting reference backend on http://127.0.0.1:$PORT (dir $DATA_DIR)"
# Run from backend/ so the SPA static route (./pb_public) resolves.
(
  cd "$ROOT/backend"
  exec "$BIN" serve --http="127.0.0.1:$PORT" --dir="$DATA_DIR"
) &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM

for _ in $(seq 1 100); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

BASE_URL="http://127.0.0.1:$PORT" \
SUPER_EMAIL="$SUPER_EMAIL" \
SUPER_PASS="$SUPER_PASS" \
node "$ROOT/worker/scripts/seed-reference.mjs"

echo "reference backend ready on http://127.0.0.1:$PORT"
wait "$SERVER_PID"
