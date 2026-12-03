#!/usr/bin/env bash
# One JSON sample of a compose project's hds, proxy and mysql (docs/HOSTING.md "Soak test"), for proxy-scale-soak.mjs --sample:
# resident memory and open file descriptors of each dotnet process, CPU %, and MySQL's open connections.
#   web/tools/soak-sample-docker.sh <compose project>
set -euo pipefail
p="${1:?compose project}"
proc() { # <container>: "rssKB fds threads" of PID 1's dotnet (the server runs as PID 1)
  docker exec "$1" sh -c 'echo "$(awk "/VmRSS/{print \$2}" /proc/1/status) $(ls /proc/1/fd | wc -l) $(awk "/Threads/{print \$2}" /proc/1/status)"'
}
read -r hrss hfd hthr <<<"$(proc "$p-hds-1")"
read -r prss pfd pthr <<<"$(proc "$p-proxy-1")"
cpu=$(docker stats --no-stream --format '{{.Name}} {{.CPUPerc}}' "$p-hds-1" "$p-proxy-1" | tr -d '%' | awk '{printf "\"%sCpu\":%s,", ($1 ~ /hds/ ? "hds" : "proxy"), $2}')
db=$(docker exec "$p-mysql-1" sh -c 'MYSQL_PWD="$(cat /run/secrets/mysql_root_password)" mysql -uroot -N -e "SHOW GLOBAL STATUS WHERE Variable_name IN (\"Threads_connected\",\"Max_used_connections\")"' | awk '{printf "\"db%s\":%s,", $1, $2}')
echo "{${cpu}${db}\"hdsRssMB\":$((hrss/1024)),\"hdsFds\":$hfd,\"hdsThreads\":$hthr,\"proxyRssMB\":$((prss/1024)),\"proxyFds\":$pfd,\"proxyThreads\":$pthr}"
