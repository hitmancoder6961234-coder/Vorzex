#!/usr/bin/env sh
# usage: ./slow-app.sh   - httpbin on :8099; /delay/3 answers after 3 s (response-time degradation)
docker run --rm --name vorzex-exp-slow -p 8099:80 kennethreitz/httpbin
