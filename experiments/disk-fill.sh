#!/usr/bin/env sh
# usage: ./disk-fill.sh <size e.g. 5G> | clean
set -eu
F=/var/tmp/vorzex-exp-fill.bin
if [ "${1:-}" = "clean" ]; then rm -f "$F"; echo "removed: $(date -u +%FT%TZ)"; exit 0; fi
echo "start: $(date -u +%FT%TZ)"
fallocate -l "${1:-5G}" "$F" || dd if=/dev/zero of="$F" bs=1M count=5120
df -h /
