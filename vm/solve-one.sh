#!/usr/bin/env bash
# Usage: solve-one.sh <definition> <payload.json> <out.json>
# Sends one solve to the local Compute. <payload.json> is the caller's raw JSON (e.g. { "values": [...] }),
# forwarded as-is; only "algo" (the definition, base64) and "pointer" are added.
# Prints the duration in ms; exits 1 if Compute didn't return 200.
set -euo pipefail
def=$1 payload=$2 out=$3
key=$(sed -n 's/^RHINO_COMPUTE_KEY=//p' /etc/rhino-compute/environment)
req=$(mktemp)
trap 'rm -f "$req"' EXIT
jq --rawfile algo <(base64 -w0 "$def") '. + { algo: $algo, pointer: null }' "$payload" > "$req" \
  || { echo "payload is not a JSON object" >&2; exit 1; }
start=$(date +%s%3N)
code=$(curl -sS -o "$out" -w '%{http_code}' -H "RhinoComputeKey: $key" -H 'Content-Type: application/json' \
  --data-binary @"$req" http://localhost:5000/grasshopper) || code=000
echo $(( $(date +%s%3N) - start ))
[ "$code" = 200 ] || { echo "compute returned HTTP $code" >&2; exit 1; }
