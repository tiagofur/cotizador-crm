#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

chmod +x scripts/e2e/server.sh scripts/e2e/run-all.sh

bash scripts/e2e/server.sh bash -c 'node scripts/e2e/flujos-api.mjs && node scripts/e2e/flujos-ui.mjs'
