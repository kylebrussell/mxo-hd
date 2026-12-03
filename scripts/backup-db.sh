#!/usr/bin/env bash
# Consistent, compressed, rotated backup of the game database.
#
#   scripts/backup-db.sh [--container NAME] [--database NAME] [--dir DIR] [--keep N]
#
# Defaults (or the same names as environment variables):
#   MXO_DB_CONTAINER  mxo-hd-mysql   the MySQL container; "" runs the local mysqldump (credentials from ~/.my.cnf)
#   MXO_DB_NAME       reality_hd
#   MXO_BACKUP_DIR    ./backups
#   MXO_BACKUP_KEEP   14             newest backups kept for this database; older ones are deleted
#   MXO_BACKUP_COPY   (unset)        a command run with the finished file as its last argument, for the off-host
#                                    copy, e.g. "rclone copy --no-traverse" plus a remote, or "aws s3 cp" plus a bucket
#
# The dump uses --single-transaction (every table is InnoDB after migration 2), so the server keeps running. The
# password is read inside the container from MYSQL_ROOT_PASSWORD or MYSQL_ROOT_PASSWORD_FILE and never printed.
# Writes <dir>/<db>-<UTC stamp>.sql.gz and a .sha256 next to it; a failed or truncated dump never replaces anything.
set -euo pipefail

container="${MXO_DB_CONTAINER-mxo-hd-mysql}"
database="${MXO_DB_NAME:-reality_hd}"
dir="${MXO_BACKUP_DIR:-./backups}"
keep="${MXO_BACKUP_KEEP:-14}"
while [ $# -gt 0 ]; do
  case "$1" in
    --container) container="$2"; shift 2 ;;
    --database) database="$2"; shift 2 ;;
    --dir) dir="$2"; shift 2 ;;
    --keep) keep="$2"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "backup-db: unknown argument $1" >&2; exit 2 ;;
  esac
done
case "$database" in *[!A-Za-z0-9_]*|"") echo "backup-db: bad database name" >&2; exit 2 ;; esac
case "$keep" in ''|*[!0-9]*) echo "backup-db: --keep must be a number" >&2; exit 2 ;; esac
[ "$keep" -ge 1 ] || { echo "backup-db: --keep must be at least 1" >&2; exit 2; }

mkdir -p "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$dir/$database-$stamp.sql.gz"
tmp="$out.partial"
trap 'rm -f "$tmp"' EXIT

dump_flags='--single-transaction --quick --routines --triggers --events --hex-blob --no-tablespaces --set-gtid-purged=OFF'
if [ -n "$container" ]; then
  docker exec "$container" sh -c '
    pw="${MYSQL_ROOT_PASSWORD:-}"
    if [ -z "$pw" ] && [ -n "${MYSQL_ROOT_PASSWORD_FILE:-}" ]; then pw="$(cat "$MYSQL_ROOT_PASSWORD_FILE")"; fi
    MYSQL_PWD="$pw" exec mysqldump -uroot '"$dump_flags"' "$1"' sh "$database" | gzip -6 > "$tmp"
else
  # shellcheck disable=SC2086
  mysqldump $dump_flags "$database" | gzip -6 > "$tmp"
fi

gzip -t "$tmp"
if ! gzip -dc "$tmp" | tail -n 1 | grep -q '^-- Dump completed'; then
  echo "backup-db: dump of $database is incomplete; nothing kept" >&2
  exit 1
fi
mv "$tmp" "$out"
trap - EXIT
( cd "$dir" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256" )
echo "backup-db: wrote $out ($(wc -c < "$out" | tr -d ' ') bytes)"

# Rotation: keep the newest $keep backups of this database.
ls -1 "$dir/$database"-*.sql.gz 2>/dev/null | sort -r | tail -n +"$((keep + 1))" | while read -r old; do
  rm -f "$old" "$old.sha256"
  echo "backup-db: rotated out $old"
done

if [ -n "${MXO_BACKUP_COPY:-}" ]; then
  # shellcheck disable=SC2086
  $MXO_BACKUP_COPY "$out"
  echo "backup-db: off-host copy done"
fi
