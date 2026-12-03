#!/bin/bash
# hds container healthcheck (deploy/Dockerfile). With the account API on (MXO_SIGNUP_HTTP=1) it asks GET /api/health,
# which starts last, after the migrations and every listener; otherwise it checks that auth accepts a connection
# (each check is then one "AuthClient ... disconnected!" line in the log).
if [ "${MXO_SIGNUP_HTTP:-}" = "1" ]; then
  url="${MXO_SIGNUP_URL:-http://127.0.0.1:11080}"
  port="${url##*:}"; port="${port%%/*}"
  exec 3<>"/dev/tcp/127.0.0.1/$port" || exit 1
  printf 'GET /api/health HTTP/1.0\r\nHost: localhost\r\n\r\n' >&3
  head -n 1 <&3 | grep -q ' 200 '
else
  exec 3<>"/dev/tcp/127.0.0.1/${MXO_AUTH_PORT:-11000}"
fi
