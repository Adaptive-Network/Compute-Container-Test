#!/usr/bin/env bash
# Usage: multisolve.sh <definition> <run dir>
# Solves every <run dir>/payloads/N.json one after another. For each payload writes
# results/N.json (Compute's response, or the error) and results/N.status ("<exitCode> <durationMs>").
# A failing payload doesn't stop the batch.
set -uo pipefail
def=$1 dir=$2
for f in "$dir"/payloads/*.json; do
  n=$(basename "$f" .json)
  ms=$(/opt/scripts/solve-one.sh "$def" "$f" "$dir/results/$n.json" 2>"$dir/results/$n.err")
  code=$?
  if [ "$code" -ne 0 ] && [ ! -s "$dir/results/$n.json" ]; then cp "$dir/results/$n.err" "$dir/results/$n.json"; fi
  echo "$code ${ms:--}" > "$dir/results/$n.status"
done
