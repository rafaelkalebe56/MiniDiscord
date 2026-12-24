#!/data/data/com.termux/files/usr/bin/bash
set -e
cd "$(dirname "$0")"
export BIND_HOST="127.0.0.1"
export PORT="${PORT:-8080}"
python app.py
