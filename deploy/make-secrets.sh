#!/usr/bin/env bash
# Creates deploy/secrets/mysql_root_password and deploy/secrets/mysql_password (32 random characters each, owner-only)
# for deploy/docker-compose.prod.yml. Never overwrites an existing secret. The directory is gitignored.
# Point the server at the app password with MXO_DB_PASSWORD_FILE=deploy/secrets/mysql_password.
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)/secrets"
mkdir -p "$dir"
chmod 700 "$dir" 2>/dev/null || true
for name in mysql_root_password mysql_password; do
  if [ -s "$dir/$name" ]; then
    echo "make-secrets: $name exists, kept"
    continue
  fi
  # head closing the pipe stops tr with SIGPIPE; that is expected, so don't let pipefail treat it as a failure.
  secret="$(LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 32 || true)"
  if [ "${#secret}" -ne 32 ]; then
    echo "make-secrets: could not read 32 random characters for $name" >&2
    exit 1
  fi
  ( umask 077; printf '%s' "$secret" > "$dir/$name" )
  echo "make-secrets: wrote $dir/$name"
done
