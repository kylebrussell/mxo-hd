#!/bin/sh
# hds container entrypoint (deploy/Dockerfile). Docker and compose secrets are bind mounts that keep the host file's
# owner and mode (make-secrets.sh and --generate-keys write them owner-only), so the app user may not be able to read
# them. As root, copy each one named by a *_FILE variable into /run/mxo for app alone, point the variable at the copy,
# and drop to app. As any other user, run as is.
set -eu
if [ "$(id -u)" = "0" ]; then
  for var in MXO_DB_PASSWORD_FILE MXO_AUTH_RSA_KEY_FILE MXO_ROOT_RSA_KEY_FILE; do
    eval "src=\${$var:-}"
    [ -n "$src" ] || continue
    dst="/run/mxo/$var"
    cp "$src" "$dst"
    chown app:app "$dst"
    chmod 400 "$dst"
    export "$var=$dst"
  done
  chown app:app /var/log/mxo-hd
  exec setpriv --reuid=app --regid=app --init-groups dotnet /app/hds.dll "$@"
fi
exec dotnet /app/hds.dll "$@"
