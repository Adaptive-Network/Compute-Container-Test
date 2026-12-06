#!/usr/bin/env bash
# Waits until Compute can actually solve. Two stages, 180 s in total:
#   1. rhino.compute answers /healthcheck. Compute requires the RhinoComputeKey header on every route,
#      health check included. This passes as soon as the front process listens, before Rhino has loaded.
#   2. Warm-up: rhino.compute only starts a compute.geometry child (the process that loads Rhino and
#      Grasshopper) when the first proxied request arrives, and /healthcheck isn't proxied. So send one cheap
#      proxied request (GET /version) and wait for its answer: it comes back once a child has loaded. Any HTTP
#      status means a child answered (even 404); 000 (no answer yet) or 502/503 mean keep waiting.
#      Without this the first /grasshopper call waits ~10 s for the child, and Rhino startup counts as solve time.
key=$(sed -n 's/^RHINO_COMPUTE_KEY=//p' /etc/rhino-compute/environment)
log="$HOME/compute.log"
deadline=$(( $(date +%s) + 180 ))
left() { echo $(( deadline - $(date +%s) )); }

fail() {
  echo "$1" >&2
  tail -n 50 "$log" >&2 || true
  exit 1
}

while :; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "RhinoComputeKey: $key" http://localhost:5000/healthcheck)
  [ "$code" = 200 ] && break
  if [ "$code" = 401 ] || [ "$code" = 403 ]; then fail "compute rejected the RhinoComputeKey (HTTP $code)"; fi
  [ "$(left)" -gt 0 ] || fail "rhino.compute not healthy after 180s"
  sleep 1
done

while :; do
  [ "$(left)" -gt 0 ] || fail "no compute.geometry child answered after 180s"
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time "$(left)" -H "RhinoComputeKey: $key" http://localhost:5000/version)
  case "$code" in
    000|502|503) sleep 1 ;;
    *) echo "compute.geometry ready (warm-up GET /version: HTTP $code)"; exit 0 ;;
  esac
done
