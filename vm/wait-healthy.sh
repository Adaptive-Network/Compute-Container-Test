#!/usr/bin/env bash
# Waits for the local Compute to answer /healthcheck. Compute requires the RhinoComputeKey header
# on every route, health check included.
# Note: rhino.compute starts its compute.geometry child (Rhino + Grasshopper) on the first solve request,
# so that first request includes the child's startup (~10 s).
key=$(sed -n 's/^RHINO_COMPUTE_KEY=//p' /etc/rhino-compute/environment)
for _ in $(seq 1 180); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "RhinoComputeKey: $key" http://localhost:5000/healthcheck)
  [ "$code" = 200 ] && exit 0
  if [ "$code" = 401 ] || [ "$code" = 403 ]; then
    echo "compute rejected the RhinoComputeKey (HTTP $code)" >&2
    exit 1
  fi
  sleep 1
done
echo "compute not healthy after 180s" >&2
tail -n 50 "$HOME/compute.log" >&2 || true
exit 1
