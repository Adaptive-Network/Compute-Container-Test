#!/usr/bin/env bash
# Starts Rhino Compute as the current user (solver). The env file is root:solver 0640, written at boot.
# Truncates the log first: a log left in a snapshot would otherwise be streamed again as this run's output,
# and wait-healthy.sh reads this run's log to see when a compute.geometry child is ready.
set -euo pipefail
set -a
. /etc/rhino-compute/environment
set +a
exec rhino-compute-start > "$HOME/compute.log" 2>&1
