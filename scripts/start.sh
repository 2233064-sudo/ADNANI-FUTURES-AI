#!/usr/bin/env bash
# Start scanner + Telegram bot + dashboard (127.0.0.1:8080). Ctrl+C to stop.
set -euo pipefail
APP_DIR="${ADNANI_HOME:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$APP_DIR"
command -v termux-wake-lock >/dev/null && termux-wake-lock || true
. .venv/bin/activate
exec python -m adnani --home "$APP_DIR" run "$@"
