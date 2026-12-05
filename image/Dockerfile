# Base image for every sandbox. Build and push with:
#   vercel vcr build docker image rhino-base:noble --push -- --provenance=false
# Sandbox does not run ENTRYPOINT/CMD; everything else happens in stage 1 (vm/install.sh).
FROM ubuntu:noble

# Bootstrap tools need network, which stage 1's allow-list doesn't give plain-http apt.
# Switch apt to an https mirror so later installs pass the SNI-based firewall.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl wget gnupg sudo jq \
 && rm -rf /var/lib/apt/lists/* \
 && sed -i -E 's#http://(archive|security)\.ubuntu\.com/ubuntu#https://mirrors.edge.kernel.org/ubuntu#g' /etc/apt/sources.list.d/ubuntu.sources
