# Hosted browser playtest

This branch captures the deployed playtest on the original combined server
and web source tree. See [the playthrough and release checks](../../web/docs/NIGHTWIRE-PLAYTEST.md)
for behavior, measurements and open testing questions.

## Host layout

The Nginx example follows the playtest's single-host layout. It expects
TLS certificates and a running world, MySQL database and browser proxy.
Use one public HTTPS origin for the page, account creation and WebSocket.

- For an existing database, [the Uriah migration](../../SQL/uriah-start.sql)
  updates the defaults for future characters. Fresh installs have those
  defaults in `SQL/reality_hd.sql`.
- Run the world with `MXO_BIND_ADDRESS=127.0.0.1` and `MXO_SIGNUP_HTTP=1`.
  The signup handler listens on loopback port 11080. Use `MXO_SIGNUP_TRUST_CF=1`
  only when the trusted reverse proxy overwrites `CF-Connecting-IP` with
  the client address, as in the example.
- Build the server and HeadlessClient together. In `web/`, run `npm ci`,
  `npm run proxy:vendor` (uses Debug output) and `npm run proxy:build`.
  Point `MXO_PROXY_VENDOR` at the matching HeadlessClient output on the
  host. Set `MXO_PUBLIC_ORIGIN` to the exact public origin without a trailing
  slash. Start the proxy with `--server 127.0.0.1:11000:10000:10000 --allow-default-ports`.
  Nginx forwards WebSocket connections to loopback port 5175.
- From `web/`, run `npm run build`. Publish `dist/assets/` and `dist/wasm/`
  under `/opt/mxo/www/` before replacing `play.html`. Keep previously
  published hashed assets available for open tabs. The optional intro at
  `media/startup.mp4` is built with [build-web-intro.sh](../../web/tools/build-web-intro.sh).
- Stage only the authorized game resources under `/var/lib/mxo-assets/install/`.
  Keep private object storage credentials on the server. Store game data,
  generated maps and media outside the source tree.

## Nginx

With Python 3.10 or newer, generate the map from the staged files. It
resolves case differences in client requests and limits the exposed paths.

```sh
python3 asset-map.py /var/lib/mxo-assets/install /etc/nginx/conf.d/00-mxo-assets.conf
```

Use [mxo.conf.example](mxo.conf.example) as the second configuration in
the Nginx HTTP context. Replace `playtest.example.org` including certificate
paths, enable `gzip on` in the HTTP context and check with `nginx -t`
before reloading. The example uses Nginx 1.24 syntax.

Verify that the full index GET is compressed and that HEAD reports the
uncompressed length. A request for bytes 512–1535 of the index or a pack
should return HTTP 206 and 1,024 original bytes. Confirm the public page
loads the current script and the proxy health endpoint reports dev mode off.
