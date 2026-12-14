#!/usr/bin/env bash
# Online SQLite backup into instance/backups (keeps last 30).
set -euo pipefail
APP_DIR="${ADNANI_HOME:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$APP_DIR"; . .venv/bin/activate
python -m adnani --home "$APP_DIR" backup
