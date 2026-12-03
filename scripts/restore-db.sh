#!/usr/bin/env bash
# Restores a backup made by scripts/backup-db.sh.
#
#   scripts/restore-db.sh FILE.sql.gz --database NAME [--container NAME] [--force]
#
# Checks the .sha256 (when present) and the gzip first. Creates the database if it doesn't exist. Refuses a
# database that already has tables unless --force is given: then the backup's tables replace the existing ones
# (tables only in the target are left alone). Stop the server before restoring over its live database.
# MXO_DB_CONTAINER (default mxo-hd-mysql; "" = local mysql with ~/.my.cnf) as for backup-db.sh.
set -euo pipefail

file=""; database=""; force=0
container="${MXO_DB_CONTAINER-mxo-hd-mysql}"
while [ $# -gt 0 ]; do
  case "$1" in
    --database) database="$2"; shift 2 ;;
    --container) container="$2"; shift 2 ;;
    --force) force=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    -*) echo "restore-db: unknown argument $1" >&2; exit 2 ;;
    *) file="$1"; shift ;;
  esac
done
[ -n "$file" ] && [ -f "$file" ] || { echo "restore-db: give the backup file" >&2; exit 2; }
case "$database" in *[!A-Za-z0-9_]*|"") echo "restore-db: give --database (letters, digits, _)" >&2; exit 2 ;; esac

if [ -f "$file.sha256" ]; then
  ( cd "$(dirname "$file")" && sha256sum -c --quiet "$(basename "$file").sha256" ) || { echo "restore-db: checksum mismatch" >&2; exit 1; }
fi
gzip -t "$file"

mysql_as_root() {
  if [ -n "$container" ]; then
    docker exec -i "$container" sh -c '
      pw="${MYSQL_ROOT_PASSWORD:-}"
      if [ -z "$pw" ] && [ -n "${MYSQL_ROOT_PASSWORD_FILE:-}" ]; then pw="$(cat "$MYSQL_ROOT_PASSWORD_FILE")"; fi
      MYSQL_PWD="$pw" exec mysql -uroot "$@"' sh "$@"
  else
    mysql "$@"
  fi
}

mysql_as_root -e "CREATE DATABASE IF NOT EXISTS \`$database\`"
tables="$(mysql_as_root -N -B -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$database'")"
if [ "$tables" != "0" ] && [ "$force" != "1" ]; then
  echo "restore-db: $database already has $tables tables; use --force to replace them" >&2
  exit 1
fi
gzip -dc "$file" | mysql_as_root "$database"
echo "restore-db: restored $file into $database ($(mysql_as_root -N -B -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$database'") tables)"
