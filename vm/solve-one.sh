#!/usr/bin/env bash
# Usage: solve-one.sh <definition> <values.json> <out.json>
# Sends one solve to the local Compute. Prints the duration in ms; exits 1 if Compute didn't return 200.
set -euo pipefail
def=$1 values=$2 out=$3
key=$(sed -n 's/^RHINO_COMPUTE_KEY=//p' /etc/rhino-compute/environment)
req=$(mktemp)
trap 'rm -f "$req"' EXIT
{ printf '{"algo":"'; base64 -w0 "$def"; printf '","pointer":null,"values":'; cat "$values"; printf '}'; } > "$req"
start=$(date +%s%3N)
code=$(curl -sS -o "$out" -w '%{http_code}' -H "RhinoComputeKey: $key" -H 'Content-Type: application/json' \
  --data-binary @"$req" http://localhost:5000/grasshopper) || code=000
echo $(( $(date +%s%3N) - start ))
[ "$code" = 200 ] || { echo "compute returned HTTP $code" >&2; exit 1; }
