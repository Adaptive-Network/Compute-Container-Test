#!/usr/bin/env bash
# Stage 1: runs as root in the base sandbox. Network: BASE_HOSTS only (src/policy.ts).
# Rhino setup follows https://developer.rhino3d.com/guides/compute/compute-linux-getting-started/
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
VM=/opt/rhino-vm   # uploaded by src/sandbox.ts startBase()

echo "== .NET 10.0.102"
wget -q https://dotnet.microsoft.com/download/dotnet/scripts/v1/dotnet-install.sh -O /tmp/dotnet-install.sh
bash /tmp/dotnet-install.sh --version 10.0.102 --install-dir /usr/share/dotnet
ln -sf /usr/share/dotnet/dotnet /usr/local/bin/dotnet

echo "== McNeel apt repo + rhino-compute + yak-cli"
wget -qO- https://mcneel-packages.s3.amazonaws.com/mcneel-packages.gpg.key | gpg --dearmor -o /usr/share/keyrings/mcneel-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/mcneel-archive-keyring.gpg] https://mcneel-packages.s3.amazonaws.com/deb stable main" \
  > /etc/apt/sources.list.d/mcneel.list
apt-get update
apt-get install -y rhino-compute yak-cli

echo "== directories and scripts"
install -d -m 0755 /opt/definitions /opt/scripts /etc/rhino-compute
install -d -m 0755 -o solver -g solver /var/log/rhino-compute
for f in fetch-definition run-compute.sh wait-healthy.sh compute-io.sh solve-one.sh multisolve.sh; do
  install -m 0755 "$VM/$f" "/opt/scripts/$f"
done

echo "== gh-plugins parser"
# Build against Rhino's own GH_IO and cross-platform System.Drawing.Common (loaded from here at runtime).
RHINO_DIR=/usr/lib/rhino3d
[ -f "$RHINO_DIR/GH_IO.dll" ] || { echo "GH_IO.dll not found in $RHINO_DIR after installing rhino-compute" >&2; exit 1; }
dotnet publish "$VM/gh-plugins/gh-plugins.csproj" -c Release -o /opt/gh-plugins -p:RhinoDir="$RHINO_DIR"
ln -sf /opt/gh-plugins/gh-plugins /opt/scripts/gh-plugins
/opt/scripts/gh-plugins --self-test
echo "parsing a real binary .gh:"
/opt/scripts/gh-plugins "$VM/gh-plugins/fixtures/test.gh"

rm -rf "$VM"
echo "base install complete"
