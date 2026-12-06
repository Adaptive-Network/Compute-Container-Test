#!/usr/bin/env bash
# One-time Garage bootstrap, after `docker compose up -d`. Run it from anywhere (or double-click it on Windows):
#   bash garage/init.sh
# Lays out the single node, creates the `scripts` bucket and two keys, and writes them into the repo's .env:
#   ui      read + write  (the web UI uploads scripts)    -> GARAGE_UI_KEY_ID, GARAGE_UI_SECRET
#   reader  read only     (the API and the mock provider) -> GARAGE_READ_KEY_ID, GARAGE_READ_SECRET
# Safe to re-run: existing layout, bucket and keys are kept, and .env gets the same keys again.
set -euo pipefail
cd "$(dirname "$0")/.."   # repo root: docker-compose.yml and .env live here

# Keep the window open when the script was double-clicked, so its output (and any error) can be read.
[ -t 0 ] && trap 'echo; read -rp "Press Enter to close. " _' EXIT

g() { MSYS_NO_PATHCONV=1 docker compose exec -T garage /garage "$@"; } # MSYS_NO_PATHCONV: stop Git Bash rewriting /garage

node=$(g node id -q | cut -d@ -f1)
if g layout show | grep -q "No nodes currently have a role"; then
  g layout assign -z dc1 -c 1G "$node"
  g layout apply --version 1
fi

g bucket info scripts >/dev/null 2>&1 || g bucket create scripts

key() { # prints "<id> <secret>" for key $1, creating it if needed
  local out
  out=$(g key info "$1" --show-secret 2>/dev/null || g key create "$1")
  echo "$(awk '/Key ID/ {print $NF}' <<<"$out") $(awk '/Secret key/ {print $NF}' <<<"$out")"
}
read -r ui_id ui_secret < <(key ui)
read -r rd_id rd_secret < <(key reader)
[ -n "$ui_secret" ] && [ -n "$rd_secret" ] || { echo "could not read the key secrets from garage" >&2; exit 1; }
g bucket allow --read --write scripts --key ui >/dev/null
g bucket allow --read scripts --key reader >/dev/null

# Replace (or add) each key line in .env; the secrets are never printed.
[ -f .env ] || { echo ".env not found in $(pwd); copy .env.example to .env first" >&2; exit 1; }
set_env() {
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env
  else [ -z "$(tail -c1 .env)" ] || echo >> .env; printf '%s=%s\n' "$1" "$2" >> .env; fi
}
set_env GARAGE_UI_KEY_ID "$ui_id"
set_env GARAGE_UI_SECRET "$ui_secret"
set_env GARAGE_READ_KEY_ID "$rd_id"
set_env GARAGE_READ_SECRET "$rd_secret"

echo
echo "Garage is ready. Wrote the keys to .env: ui $ui_id (read/write), reader $rd_id (read only)."
echo "Next: docker compose up -d provider, and restart pnpm dev:local and pnpm -C web dev if they're running."
