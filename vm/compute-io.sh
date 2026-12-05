#!/usr/bin/env bash
# Usage: compute-io.sh <definition>   -> prints Compute's /io JSON for the definition.
set -euo pipefail
key=$(sed -n 's/^RHINO_COMPUTE_KEY=//p' /etc/rhino-compute/environment)
req=$(mktemp)
trap 'rm -f "$req"' EXIT
{ printf '{"algo":"'; base64 -w0 "$1"; printf '"}'; } > "$req"
curl -sS -f -H "RhinoComputeKey: $key" -H 'Content-Type: application/json' --data-binary @"$req" http://localhost:5000/io
