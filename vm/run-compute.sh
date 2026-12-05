#!/usr/bin/env bash
# Starts Rhino Compute as the current user (solver). The env file is root:solver 0640, written at boot.
set -euo pipefail
set -a
. /etc/rhino-compute/environment
set +a
exec rhino-compute-start >> "$HOME/compute.log" 2>&1
