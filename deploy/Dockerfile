# syntax=docker/dockerfile:1
# Images for the game server (target hds) and the browser client's WebSocket proxy (target proxy), built from the
# repository root. deploy/docker-compose.prod.yml builds both; by hand:
#
#   docker build -f deploy/Dockerfile --target hds   -t mxo-hd/hds .
#   docker build -f deploy/Dockerfile --target proxy -t mxo-hd/proxy .
#
# Neither image holds a secret: keys and the database password come in at run time (docs/HOSTING.md, "Docker").

FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src
COPY global.json Config.xml.dist WorldConfig.xml.dist ./
COPY hds/ hds/
COPY data/ data/
COPY tools/PacketResearch/ tools/PacketResearch/
COPY tools/HeadlessClient/ tools/HeadlessClient/
COPY web/proxy/ web/proxy/
RUN dotnet publish "hds/Hardline Dreams MxO server.csproj" -c Release -o /out/hds --nologo
# The proxy loads HeadlessClient (and through it hds) at run time from MXO_PROXY_VENDOR (web/proxy/Program.cs). It
# uses their protocol code only, so the copy of the game data that comes along with the hds reference is dropped.
RUN dotnet build tools/HeadlessClient/HeadlessClient.csproj -c Release -o /out/vendor --nologo \
 && rm -rf /out/vendor/data
RUN dotnet publish web/proxy/MxoProxy.csproj -c Release -o /out/proxy --nologo -p:VendorDir=/out/vendor/

FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS hds
# The server writes ServerLog.txt and its other logs to its working directory: a volume in the compose file.
# Config.xml is optional: without one the bundled Config.xml.dist applies and MXO_DB_* override it.
COPY --from=build /out/hds /app
COPY deploy/docker/hds-entrypoint.sh /usr/local/bin/hds-entrypoint
COPY deploy/docker/hds-healthcheck.sh /usr/local/bin/hds-healthcheck
RUN chmod 755 /usr/local/bin/hds-entrypoint /usr/local/bin/hds-healthcheck \
 && mkdir -p /var/log/mxo-hd /run/mxo \
 && chown app:app /var/log/mxo-hd /run/mxo
WORKDIR /var/log/mxo-hd
ENV MXO_ENV=production \
    ASPNETCORE_HTTP_PORTS= \
    MXO_AUTH_PORT=12000 \
    MXO_MARGIN_PORT=12001 \
    MXO_WORLD_PORT=12001
EXPOSE 12000/tcp 12001/tcp 12001/udp 11080/tcp
# Starts as root only to hand the mounted secrets to the app user (their owner and mode come from the host), then
# runs the server as app. exec keeps dotnet as PID 1, so docker stop's SIGTERM reaches the graceful shutdown.
ENTRYPOINT ["hds-entrypoint"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=120s --retries=4 \
  CMD ["hds-healthcheck"]

FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS proxy
# DOTNET_GCDynamicAdaptationMode=1: Server GC sizes its heaps to the load (DATAS) instead of keeping one per CPU.
# The soak (docs/HOSTING.md) measured 309 MB instead of 1023 MB for 50 players on 16 CPUs, at the same round trips.
COPY --from=build /out/vendor /vendor
COPY --from=build /out/proxy /app
WORKDIR /app
ENV MXO_ENV=production \
    ASPNETCORE_HTTP_PORTS= \
    MXO_PROXY_VENDOR=/vendor \
    DOTNET_GCDynamicAdaptationMode=1 \
    MXO_PROXY_BIND=0.0.0.0 \
    MXO_PROXY_PORT=5175
EXPOSE 5175/tcp
USER app
ENTRYPOINT ["dotnet", "/app/MxoProxy.dll"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=4 \
  CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/${MXO_PROXY_PORT:-5175} && printf "GET /health HTTP/1.0\r\nHost: localhost\r\n\r\n" >&3 && head -n 1 <&3 | grep -q " 200 "' || exit 1
