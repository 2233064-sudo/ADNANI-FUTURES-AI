#!/data/data/com.termux/files/usr/bin/bash
# ADNANI FUTURES AI – Termux installer (Android). Safe to re-run.
# It never overwrites an existing .env or database.
set -euo pipefail
APP_DIR="${ADNANI_HOME:-$HOME/adnani-trade}"
REPO="https://github.com/2233064-sudo/ADNANI-FUTURES-AI.git"

pkg update -y
pkg install -y python git

if [ -d "$APP_DIR/.git" ]; then
  echo "[*] updating existing checkout in $APP_DIR"
  git -C "$APP_DIR" pull --ff-only
elif [ -d "$APP_DIR" ]; then
  echo "[!] $APP_DIR exists but is not a git checkout. Backing up and cloning next to it."
  cp -a "$APP_DIR" "$APP_DIR.bak.$(date +%Y%m%d%H%M%S)"
  tmp="$(mktemp -d)"; git clone "$REPO" "$tmp/src"
  cp -an "$tmp/src/." "$APP_DIR/"   # -n: never overwrite user files (.env, instance/, logs/)
  rm -rf "$tmp"
else
  git clone "$REPO" "$APP_DIR"
fi

cd "$APP_DIR"
[ -d .venv ] || python -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt

python -m adnani init
python -m adnani setup          # asks for the Telegram token (hidden), creates dashboard password
echo "[✓] installed. Starting now – keep Termux open. Next time: bash $APP_DIR/scripts/start.sh"
exec bash "$APP_DIR/scripts/start.sh"
