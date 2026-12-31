#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

PORT="${E2E_PORT:-3011}"
TMP_DIR="$(mktemp -d /tmp/nahu-e2e-XXXXXX)"
SERVER_PID=""
SERVER_LOG="${TMP_DIR}/server.log"

cleanup() {
  if [[ -n "${SERVER_PID}" ]] && kill -0 "${SERVER_PID}" 2>/dev/null; then
    kill "${SERVER_PID}" 2>/dev/null || true
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT INT TERM

export DATABASE_URL="file:${TMP_DIR}/e2e.db"
export AUTH_SECRET="${E2E_AUTH_SECRET:-$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')}"
export E2E_TEST_PASS="${E2E_TEST_PASS:-$(node -e 'console.log("E2e-" + require("crypto").randomBytes(12).toString("hex") + "!")')}"
export PORT
export HOSTNAME="127.0.0.1"
export NODE_ENV="production"
export E2E_BASE_URL="http://127.0.0.1:${PORT}"

if [[ ! -f ".next/standalone/server.js" ]]; then
  echo "[e2e] Building Next.js standalone server..."
  bun run build
fi

mkdir -p .next/standalone/.next
cp -r .next/static .next/standalone/.next/ 2>/dev/null || true
cp -r public .next/standalone/ 2>/dev/null || true

echo "[e2e] Preparing temporary SQLite DB at ${DATABASE_URL}..."
bunx prisma db push --skip-generate >/dev/null
bun prisma/seed.ts >/dev/null
bun scripts/e2e/seed-e2e-users.ts >/dev/null

echo "[e2e] Starting standalone server on ${E2E_BASE_URL}..."
bun .next/standalone/server.js >"${SERVER_LOG}" 2>&1 &
SERVER_PID=$!

READY=0
for _ in $(seq 1 60); do
  if curl -sf "${E2E_BASE_URL}/api/auth/session" >/dev/null 2>&1; then
    READY=1
    break
  fi
  if ! kill -0 "${SERVER_PID}" 2>/dev/null; then
    echo "[e2e] Server exited unexpectedly. Logs:"
    cat "${SERVER_LOG}"
    exit 1
  fi
  sleep 0.5
done

if [[ "${READY}" -ne 1 ]]; then
  echo "[e2e] Timed out waiting for server at ${E2E_BASE_URL}. Logs:"
  cat "${SERVER_LOG}"
  exit 1
fi

"$@"
