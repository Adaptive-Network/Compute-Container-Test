#!/usr/bin/env bash
# Waits until Compute can actually solve. Two stages, 180 s in total:
#   1. rhino.compute answers /healthcheck. Compute requires the RhinoComputeKey header on every route,
#      health check included. This passes as soon as the front process listens, before Rhino has loaded.
#   2. A compute.geometry child (the process that loads Rhino + Grasshopper) is listening. Without this,
#      the first /grasshopper call waits ~10 s for the child, and Rhino startup gets counted as solve time.
#      Detected from this run's log: "CG 6001 ... Now listening on: http://localhost:6001" (colour codes between).
key=$(sed -n 's/^RHINO_COMPUTE_KEY=//p' /etc/rhino-compute/environment)
log="$HOME/compute.log"
deadline=$(( $(date +%s) + 180 ))

fail() {
  echo "$1" >&2
  tail -n 50 "$log" >&2 || true
  exit 1
}

until [ "$(curl -s -o /dev/null -w '%{http_code}' -H "RhinoComputeKey: $key" http://localhost:5000/healthcheck)" = 200 ]; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "RhinoComputeKey: $key" http://localhost:5000/healthcheck)
  if [ "$code" = 401 ] || [ "$code" = 403 ]; then fail "compute rejected the RhinoComputeKey (HTTP $code)"; fi
  [ "$(date +%s)" -lt "$deadline" ] || fail "rhino.compute not healthy after 180s"
  sleep 1
done

until grep -aqE 'Now listening on: .*localhost:60[0-9]{2}' "$log" 2>/dev/null; do
  [ "$(date +%s)" -lt "$deadline" ] || fail "no compute.geometry child ready after 180s"
  sleep 0.5
done
