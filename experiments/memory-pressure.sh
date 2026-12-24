#!/usr/bin/env sh
# usage: ./memory-pressure.sh <seconds> <size e.g. 1500M>
set -eu
SECS=${1:-600}; SIZE=${2:-1G}
echo "start: $(date -u +%FT%TZ)"
docker run --rm --name vorzex-exp-mem alpine:3.20 sh -c "apk add -q stress-ng && stress-ng --vm 1 --vm-bytes ${SIZE} --vm-keep --timeout ${SECS}s"
echo "end:   $(date -u +%FT%TZ)"
