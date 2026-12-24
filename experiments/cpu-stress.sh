#!/usr/bin/env sh
# usage: ./cpu-stress.sh <seconds>   - saturates all CPUs inside a throw-away container
set -eu
SECS=${1:-600}
echo "start: $(date -u +%FT%TZ)"
docker run --rm --name vorzex-exp-cpu alpine:3.20 sh -c "apk add -q stress-ng && stress-ng --cpu 0 --timeout ${SECS}s"
echo "end:   $(date -u +%FT%TZ)"
