# Hosting mxo-hd

Operator notes for running the server for real players. Each section is owned by the lane that wrote it; add yours as
its own section. Dev and QA setups need none of this: everything here is opt-in.

## Stopping and restarting the server (shutdown procedure)

Stop the server only through a graceful shutdown. It saves every online player first; killing the process loses up to
20 s of each player's movement (the autosave interval).

**What starts a graceful shutdown:**

| How | When to use it |
|---|---|
| `SIGTERM` | `docker stop`, `systemctl stop`, `kill <pid>` |
| `SIGINT` (Ctrl+C) | running in a terminal |
| `SIGHUP` / closing the console window | Windows console |
| `shutdown [seconds]` typed on the server's standard input | interactive runs; also `stop`, `quit` and `exit` |

**What a shutdown does, in order:**

1. It stops accepting new logins (the auth listener closes).
2. It tells everyone in the world, as a system chat line: "The server is shutting down for maintenance in N seconds.
   Your progress will be saved." With a wait of 0 the line ends "now".
3. It waits out the grace period. A long wait repeats the line 10 s before the end. A second `shutdown`, Ctrl+C or
   `SIGTERM` skips the rest of the wait.
4. It stops the world threads, so no autosave or idle reap races the final pass, then world traffic (UDP).
5. For every online player it saves the position and appearance, and the active mission checkpoint.
6. It marks everyone offline, flushes the log and exits.

Inventory, cash, XP, crews and faction changes don't need step 5: they're already written to the database when they
happen.

The exit code is 0 when every player was saved and 1 when any save failed. The log shows the result:

```
[SHUTDOWN] Graceful shutdown requested (signal SIGTERM), grace 0 s
[SHUTDOWN] Saved 12 of 12 online players (0 skipped, 0 failed) in 85 ms; server stopped
```

**Settings:**

| Variable | Default | Meaning |
|---|---|---|
| `MXO_SHUTDOWN_GRACE_SECONDS` | `0` | Seconds between the announcement and the save, for signals and a bare `shutdown`. At most 600. |

**Give the process enough time.** The supervisor must wait longer than the grace period plus a few seconds for the save
before it kills the process:

- Docker's default `stop_grace_period` is 10 s. Set it in the compose file:

  ```yaml
  stop_grace_period: 90s   # MXO_SHUTDOWN_GRACE_SECONDS=60 plus the save
  ```

- For systemd, set `TimeoutStopSec=` the same way. Keep the default `KillSignal=SIGTERM`.

**Other ways a session ends:**

- A jack-out (80 fe 00) saves the player's position at once. This already worked before.
- A dropped connection is reaped after 30 s of silence, and the reap now saves the last position too. Before, only the
  20 s autosave covered it.
- Each session is saved once: a jack-out's later reap doesn't write again.

**Crashes:** an unhandled exception is logged as `[FATAL] Unhandled exception ...`. The server then tries for up to
10 s to save who it can, and flushes the log before the process ends. Unobserved task exceptions are logged as
`[ERROR] Unobserved task exception` and don't stop the server.

## Front door (landing page, sign-up, accounts)

Players arrive at a landing page, check their browser, create an account, and log in to the browser client. Code:
`web/welcome.html` and `web/src/frontdoor/`, `web/play.html` (its login card), and hds's account API
(`hds/accounts/SignupHost.cs`, docs/ACCOUNTS.md).

### Build the production web client

```
cd web
npm ci
MXO_WEB_ENV=production npm run build      # PowerShell: $env:MXO_WEB_ENV='production'; npm run build
```

`dist/` then holds the site:

- `index.html` (a copy of `welcome.html`): the landing page. It says what the server is, checks for WebGPU before anything
  big is downloaded (with the list of browsers that work when it fails), and has the account forms (create, change
  password, forgot password), the rules, the privacy note and the host's contact link. It loads one small script.
- `play.html`: the client, with a login card in place of the dev panel. No prefilled credentials; Enter logs in; login
  errors are sentences; the card has the same account forms and hides while the player is in a world. Hidden or off: the
  proxy URL box, "Choose MxO folder", the `?sector` and `?save + DB` buttons, the debug overlay and page log, and fly mode
  (F). Dev URL parameters (`?e2e`, `?auto`, `?walk`, `?user`, `?assets`, `?hosted`, `?derived`) are ignored.
- `assets/`, `wasm/`: the bundles. Serve `assets/` with long-lived caching (the file names are content hashes) and the
  HTML files with `Cache-Control: no-cache`.

Without `MXO_WEB_ENV=production` the build is the dev build, exactly as before (QA pairs and perf runs use it). On a dev
build, `play.html?frontdoor=1` previews the login card while keeping dev URL parameters.

### `mxo-config.json`

Put an `mxo-config.json` next to the HTML files (it isn't part of the build; nothing in it is secret). Every key is
optional; a missing or malformed file means the defaults.

```json
{
  "name": "Example Matrix Online server",
  "assets": {
    "raw": "https://cdn.example.org/install/",
    "hosted": "https://cdn.example.org/hosted/",
    "derived": "https://cdn.example.org/derived/"
  },
  "api": "/api",
  "turnstileSiteKey": "0x4AAAAAAA...",
  "contact": { "label": "Discord", "href": "https://discord.gg/example" },
  "rules": ["Be decent to other players.", "No cheating, bots or exploits."],
  "privacy": ["What we store: ..."],
  "downloadNote": "The first visit downloads a few hundred MB of game data; later visits use the browser's cache."
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `name` | "THE MATRIX ONLINE" | Shown on the landing page, the login card and the tab title. |
| `assets.raw` | `/install/` (the dev server's route) | The raw install, read by byte ranges; the fallback for a missing hosted file. |
| `assets.hosted` | none | The install's browser layout from `web/tools/host-install.ts` (docs: web/docs/PERF.md "Hosted load"). With it the raw install is optional. |
| `assets.derived` | none | Prebuilt derived data from `web/tools/prebuild.ts`. |
| `api` | `/api` | Base URL of hds's account API. Same origin is simplest; another origin needs `MXO_SIGNUP_CORS_ORIGIN` on hds. |
| `turnstileSiteKey` | none | Shows Cloudflare Turnstile on the sign-up form. Pair it with `MXO_TURNSTILE_SECRET` on hds, or sign-ups fail closed. |
| `contact` | a "not set yet" line | Where players and rights holders reach the host (password resets, takedown requests). `https:` or `mailto:`. |
| `rules`, `privacy` | built-in defaults (`web/src/frontdoor/texts.ts`) | Plain-text paragraphs. The default privacy note describes what hds stores; adjust it to your logs and jurisdiction. |
| `downloadNote` | none | A line next to the browser check. |

URLs must be `https:`/`http:` or paths on the site; anything else is dropped. In a dev build, `?assets=`, `&hosted=` and
`&derived=` still win over the file (the perf and hosted-load harnesses use them), and the file is read only with
`?frontdoor=1`.

### Account API

Run hds with the account API on loopback and route `/api/` to it from the reverse proxy that serves the site:

| hds setting | Value for a public site |
| --- | --- |
| `MXO_SIGNUP_HTTP` | `1` |
| `MXO_SIGNUP_URL` | `http://127.0.0.1:11080` (the default; keep it on loopback) |
| `MXO_SIGNUP_TRUST_CF` | `1` behind a Cloudflare Tunnel (believe `CF-Connecting-IP` from loopback only) |
| `MXO_TURNSTILE_SECRET` | the secret for `turnstileSiteKey` |
| `MXO_SIGNUP_PER_IP_LIMIT`, `MXO_SIGNUP_GLOBAL_LIMIT`, `MXO_ACCOUNT_PER_IP_LIMIT`, `MXO_SIGNUP_WINDOW_SECONDS` | defaults 10, 100, 20, 600 |

Endpoints (docs/ACCOUNTS.md has the replies): `POST /api/signup`, `POST /api/account/password` (change, with the current
password), `POST /api/account/reset` (with a host-issued token), `GET /api/health`.

Example reverse-proxy routes (Caddy), with the game's WebSocket route from the proxy section:

```
play.example.org {
  handle /api/* {
    reverse_proxy 127.0.0.1:11080
  }
  handle {
    root * /srv/mxo-web/dist
    @immutable path /assets/*
    header @immutable Cache-Control "public, max-age=31536000, immutable"
    file_server
  }
}
```

### Password resets

The server sends no email. A player who forgot their password asks you through the `contact` link. When you're satisfied
it's them, run from hds's folder (it reads `Config.xml` and `MXO_DB_NAME` like the server):

```
dotnet hds.dll --issue-reset-token <username> [--ttl-hours N]
```

and give them the printed token privately. They enter it in "Forgot password" on the landing page or the login card. It
works once, expires after 24 hours (or `--ttl-hours`, at most 7 days), and a new token replaces the old one.

### Checks

- `npm test` in `web/` (unit tests: `tests/frontdoor.test.ts`), and hds's `AccountSelfServiceTests` /
  HeadlessClient `account-password`.
- The end-to-end run `play.html?e2e=frontdoor` on a dev pair whose hds runs the API (`MXO_SIGNUP_HTTP=1`,
  `MXO_SIGNUP_URL=http://127.0.0.1:<port>` in the proxy's environment, and `MXO_SIGNUP_PORT=<port>` for `vite preview` so
  `/api` reaches it): it checks the dev controls are hidden, signs up through the form, changes the password through the
  form, logs in through the card, creates a character and reaches the world.
- The first-hour run `play.html?e2e=firsthour`, on the same kind of pair: a new player's first hour from the front door, the
  existing checks chained (`src/e2e/firsthour.ts`). It runs the front door as above, then chat (an area line, and a tell
  the observer receives), Tyndall's Courier to its reward plus a second mission left open, the nearest vendor (buy the
  cheapest thing we can afford and wear, then wear it), a hardline to another district, and finally log out and back in.
  After the relog the position, district, bag, worn items, money, experience and the open mission must match. Every step
  must end with `problems: []`. It sends no `?` dev commands; as in `?e2e=mission`, a leg the nav mesh can't route is
  finished by placing the character. One run takes about 2 minutes, 31 s of it the logout's jack-out.

## GM accounts and chat commands

- **Production mode.** Set `MXO_ENV=production`. The server then refuses to start while any dev or QA switch is on:
  `MXO_DEV_COMMANDS`, `MXO_DEV_ANY_PASSWORD`, `MXO_DROP_*`, or any `MXO_*_QA*`, `*FIXTURE*` or `*PROBE*` variable. It names
  each one it finds.
- **Chat commands.** Every `?` command is refused for plain players.
- **Moderators and GMs.** Give them a level in the database:

  ```sql
  UPDATE users SET gm_level = 2 WHERE username = 'SomeGM';
  ```

  The levels are 1 moderator, 2 game master and 3 admin. A level takes effect within 30 seconds; no relog is needed.
- **Character-id GMs.** `MXO_GM_CHARACTER_IDS=<charId,...>` still works and makes those characters game masters (level 2).
- **Audit log.** Every command a GM runs is logged with their name, character id and level.
- **Moderation.** In game, GMs have `?kick`, `?mute`/`?unmute` and `?announce` (level 1), plus `?ban <handle>
  <30m|2h|7d|perm>`/`?unban` and `?maintenance <minutes>` (level 2).
  - A ban disconnects the player at once.
  - A timed ban ends by itself.
  - Every action is recorded in `moderation_log`.
  - The same commands, without the `?`, also work on the server console (stdin), for moderating without being in game,
    for example `ban Griefer 7d botting`.
- **Database name.** Don't name a production database `mxotest_*`. Outside production that prefix means a disposable test
  database, where every command is open.

The full command table and the gate's rules are in [GM-COMMANDS.md](GM-COMMANDS.md).

## Web proxy (WebSocket) and reverse proxy

The browser client never speaks the game's native protocol. It opens one WebSocket to `web/proxy` (C#), which logs in
to auth, loads the character through margin and runs the world UDP session for it (`web/proxy/BrowserSession.cs`).
The login (user and password) travels on that WebSocket, so a public site serves it over TLS only.

### Layout

```
browser ──https/wss──▶ reverse proxy (Caddy / nginx, TLS)
                          ├─ /            static files: web/dist (vite build)
                          └─ /proxy/ws ──▶ web/proxy  127.0.0.1:5175  (--public)
                                              └─ tcp/udp ──▶ hds  auth / margin / world (loopback)
```

- The page always connects to `wss://<its own host>/proxy/ws` (`web/src/net/proxy-url.ts`). On a hosted page (any
  host that isn't loopback or `*.localhost`), `?proxy=` and the dev panel's URL box are ignored, so a link can't send
  a player's password to another server or over plain `ws://`. Pages served from this machine (vite dev and preview,
  the QA pairs, the e2e runner) keep both overrides.
- Route only `/proxy/ws` to the proxy. Its `/health` stays on the private side, and in production it has no `/dev/*`
  routes at all.
- hds's native ports can stay private (`MXO_BIND_ADDRESS=127.0.0.1`) when only the web client is offered.

### Production mode

`--public` (or `MXO_ENV=production`, also `prod`) turns it on. The proxy then:

- needs a persistent emulator: `--server host:auth:margin:world` (no disposable dev server, no throwaway database);
- refuses every dev switch: `--dev`, `--observer`, `--drop-leftovers`, `--allow-default-ports`, `MXO_PROXY_RTT_MS`,
  and `MXO_DEV_ANY_PASSWORD` set in its environment;
- needs the site's origin(s) and accepts a WebSocket only from them. A request without an `Origin` header (not a
  browser) or from a local page is refused with 403;
- serves no `/dev/*` routes, and its `hello` doesn't name the emulator's address or ports;
- turns the limits below on.

| Flag | Environment | Default | |
| --- | --- | --- | --- |
| `--public` | `MXO_ENV=production` | off | production mode |
| `--server h:a:m:w` | `MXO_PROXY_SERVER` | dev server | the emulator: host, auth, margin, world ports |
| `--allowed-origin <origin>` (repeat or comma list) | `MXO_PROXY_ALLOWED_ORIGINS` | none | e.g. `https://play.example.org` |
| `--bind <address>` | `MXO_PROXY_BIND` | `127.0.0.1` | dev mode refuses anything but loopback |
| `--port <n>` | `MXO_PROXY_PORT` | 5175 | |
| `--trusted-proxy <ip or cidr>` (repeat or comma list) | `MXO_PROXY_TRUSTED_PROXIES` | none | peers whose `X-Forwarded-For` is believed |

Limits (production default; dev default is off, 0 = off; each flag works in either mode):

| Flag | Production | What happens |
| --- | --- | --- |
| `--max-sessions` | 500 | open sessions overall; past it, new upgrades get 503 + `Retry-After` |
| `--max-sessions-per-ip` | 8 | per client address; 429 |
| `--connects-per-minute` | 30 | new connections per address per 60 s, refused ones included; 429 |
| `--login-deadline` (s) | 30 | no successful login by then: closed (1008) |
| `--max-login-attempts` | 5 | login messages per connection; the next one closes it (1008) |
| `--idle-timeout` (s) | 1800 | nothing from the browser for that long: closed (1000). The client sends positions only while moving, so this is AFK time |
| `--message-rate`, `--message-burst` | 60/s, 300 | token bucket on browser messages; over it, closed (1008). Play sends at most ~10 position updates a second plus its RPCs (the proxy logs each session's peak rate when it closes) |
| `--max-backlog` | 20000 | world events waiting for a browser that isn't reading; past it, the session is shed (1008) |
| `--send-timeout` (s) | 15 | one frame to the browser blocked that long: shed |

Messages are also capped at 1 MiB each (both modes).

### Client address and the login lockout

hds's `LoginThrottle` locks an address after 20 failed logins in 15 minutes (docs/ACCOUNTS.md), but exempts loopback,
and every web login reaches auth from the proxy. So the proxy tells auth who the player is:

1. The proxy works out the browser's address: the TCP peer, or, when that peer is a `--trusted-proxy`, the nearest
   untrusted entry of `X-Forwarded-For` (walked from the right). Without trusted proxies the header is ignored, so a
   client can't pick its own address. Configure exactly the reverse proxy's address (usually `127.0.0.1`).
2. Before a login it sends that address to auth in a non-retail frame, `F0 <family 4|6> <address>`
   (`hds/auth/ForwardedClientAddress.cs`). Auth accepts it once, before the auth request, and only from a trusted peer:
   loopback, or an address in hds's `MXO_AUTH_TRUSTED_PROXIES` (comma list; set it if the proxy runs in another
   container). From anyone else the session is dropped.
3. The throttle counts the login against the player's address. A loopback browser (dev) sends no frame, so local
   logins are byte-for-byte what they were.

Run the proxy against an hds from the same release: an older hds doesn't know `F0` and drops the login.
HeadlessClient scenario `auth-forwarded-address` checks it end to end (20 failures from one forwarded address lock that
address; another forwarded address and the proxy itself still log in).

The proxy also caps connections and login attempts per address itself (above), before auth is involved.

### Caddy

The whole site, with the front door's routes above:

```
play.example.org {
	encode zstd gzip
	handle /proxy/ws {
		rewrite * /ws
		reverse_proxy 127.0.0.1:5175
	}
	handle /api/* {
		reverse_proxy 127.0.0.1:11080
	}
	handle {
		root * /srv/mxo-web/dist
		file_server
	}
}
```

Caddy terminates TLS (automatic certificates), proxies WebSockets without extra settings, and sets `X-Forwarded-For`
to the address it saw (it ignores a client-sent one unless `trusted_proxies` says otherwise), so the proxy runs with
`--trusted-proxy 127.0.0.1`.

### nginx

```
location = /proxy/ws {
    proxy_pass http://127.0.0.1:5175/ws;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header Origin $http_origin;
    proxy_set_header X-Forwarded-For $remote_addr;   # replace, never append a client-sent value
    proxy_read_timeout 3600s;                         # the default 60 s drops quiet sessions
    proxy_send_timeout 3600s;
}
```

### Running it

The proxy loads HeadlessClient and hds from a vendored build (docs: `web/proxy/MxoProxy.csproj`):

```
dotnet build tools/HeadlessClient -c Debug      # builds hds too
cd web && npm ci && npm run proxy:vendor && npm run build
dotnet run --project proxy -c Release -- --public \
  --server 127.0.0.1:10001:10002:10000 \
  --allowed-origin https://play.example.org \
  --trusted-proxy 127.0.0.1
```

It prints the origins, trusted proxies and limits it runs with, and exits with status 2 and a reason on a refused
setting.

### Production smoke

`web/tools/proxy-smoke.mjs` checks a running `--public` proxy: the configured origin is accepted, a foreign origin, a
local page and a missing `Origin` get 403, the per-address cap answers 429, a session without a login is closed (1008),
and a login sent with an `X-Forwarded-For` address reaches auth (forwarded as `F0`) and returns the character list.

```
# a persistent emulator, e.g. the dev proxy's disposable one (its log prints the ports), then:
dotnet run --project web/proxy --no-build -- --public --port 5497 --server 127.0.0.1:<auth>:<margin>:<world> \
  --allowed-origin https://play.example.org --trusted-proxy 127.0.0.1 --max-sessions-per-ip 2 --login-deadline 5
node --experimental-websocket web/tools/proxy-smoke.mjs --url ws://127.0.0.1:5497/ws --origin https://play.example.org \
  --per-ip 2 --login-deadline 5 --login webrunner --pass x
```

### Memory

Each session streams: `WorldSession.Streaming` writes every RPC, view list, creation and problem to a channel as it
arrives, and `BrowserSession.StreamLoopAsync` forwards it, keeping nothing. (The proxy used to copy the world session's
whole, never-trimmed history every 10 ms, so memory grew with a session's length and CPU with its square.) The pump
starts before the world session request, so the world setup the client needs still arrives first and in order. In
dev the channel is unbounded (it holds only what the browser hasn't read yet); in production it is bounded by
`--max-backlog`, and a browser that falls that far behind is shed instead of stalling the world session's acks.

`web/tools/proxy-soak.mjs` holds sessions in the world (walking, and optionally chatting) and samples the proxy:

```
node --experimental-websocket web/tools/proxy-soak.mjs --url ws://127.0.0.1:5471/ws --pid <proxy pid> --minutes 15 --chat 5
```

Measured 2026-12-02 (two sessions, 15 minutes, both proxies on the same loaded machine):

| Proxy | Setup | Forwarded | Private bytes | Live heap (after a full GC) |
| --- | --- | --- | --- | --- |
| master (history copies) | dev, observer | ~3,700 | 92.6 → 269.1 MB (+9.8 MB/min) | n/a |
| this change (streaming) | dev, observer | ~3,700 | 120.6 → 102.0 MB (−0.7 MB/min) | +0.35 MB/min* |
| this change (streaming) | `--server` (no dev server, no observer), sessions in view of each other, chatting 5/s | 24,300 | 109.9 → 105.3 MB (−0.24 MB/min) | 17.7 → 17.9 MB (0.0 MB/min) |

\* In dev the proxy also keeps the disposable server's whole console output in memory (for `/dev/log`) and the
observer's history (a HeadlessPlayer for the harness): dev-only growth that a `--server` or `--public` proxy doesn't
have. Each session's own memory is flat.

## Soak test (capacity)

How the whole production stack behaves with many web players for a long time: the Docker compose stack (MySQL, hds,
the web proxy, all with `MXO_ENV=production`), reached over **wss** through a TLS front, as players reach it.

**Method.**

- **Stack:** `deploy/docker-compose.prod.yml` in a throwaway project, with one override raising the sign-up limits so
  the run can create its accounts (`MXO_SIGNUP_GLOBAL_LIMIT`, `MXO_SIGNUP_PER_IP_LIMIT`). Everything else is the
  production default: rate limits, movement checks, the proxy's caps.
- **TLS:** `web/tools/tls-front.mjs` terminates wss with a self-signed certificate and forwards to the proxy, setting
  `X-Forwarded-For` as Caddy does. Each simulated player reports its own address (`X-Soak-Client`, test only), so the
  proxy's per-address caps (8 sessions, 30 connects a minute) see one player per address.
- **Players:** `web/tools/proxy-scale-soak.mjs`. Each session signs up through the account API, logs in, creates a
  character, enters the world (Richland), walks from the spawn to its group's spot (groups of 10, 30 to 200 m out) at
  15 m/s and circles it, sending 10 position updates a second. It says a line every 30 to 40 s and times a
  `/whereami` round trip (`81 54`, browser to proxy to hds and back) every 10 s.
- **Sampling:** every 60 s, `web/tools/soak-sample-docker.sh` reads each dotnet process's resident memory, open file
  descriptors and threads from `/proc`, CPU from `docker stats`, and MySQL's `Threads_connected`.

```sh
deploy/make-secrets.sh; MXO_IMAGE_PREFIX=mxotest-soak docker compose -p mxotest-soak -f deploy/docker-compose.prod.yml build
# keys as in "Docker", then (soak.override.yml: the two sign-up limits above):
MXO_SITE_ORIGIN=https://play.example.org MXO_PROXY_HOST_PORT=5591 MXO_API_HOST_PORT=5592   docker compose -p mxotest-soak -f deploy/docker-compose.prod.yml -f soak.override.yml up -d
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 7 -subj /CN=127.0.0.1   -addext subjectAltName=IP:127.0.0.1
node web/tools/tls-front.mjs --listen 5593 --to 127.0.0.1:5591 --key key.pem --cert cert.pem &
node --experimental-websocket web/tools/proxy-scale-soak.mjs --ws wss://127.0.0.1:5593/ws --api http://127.0.0.1:5592   --insecure --sessions 200 --minutes 45 --prefix s200 --sample "bash web/tools/soak-sample-docker.sh mxotest-soak"
```

**Results** (2026-12-03, master 88fb206d; one Windows 11 machine with 16 logical CPUs and 64 GB, Docker Desktop, shared
with other work; CPU is percent of one core):

| Sessions | Length | In world at the end | Disconnects / errors | RTT p50 / p95 / p99 | hds memory | proxy memory | hds / proxy fds | hds / proxy threads | MySQL connections | hds / proxy CPU |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 (idle, fresh) | | | | | 1178 MB | 62 MB | 221 / 176 | 50 / 32 | 4 | |
| 50 | 12.7 min | 50 | 0 / 0 | 35 / 55 / 63 ms | 1343 → 1354 MB | 396 → 599 MB (peak 1268) | 280 / 364 | 106 / 160 | 10 | 4 % / 2 % |
| 100 | 15.7 min | 100 | 0 / 0 | 32 / 57 / 62 ms | 1392 → 1191 MB | 677 → 676 MB | 342 / 514 | 160 / 261 | 23 | 6 % / 4 % |
| 200 | 45.9 min | 200 | 0 / 0 | 46 / 74 / 95 ms | 1254 → 1261 MB | 767 → 638 MB | 447 / 814 | 263 / 464 | 26 | 8 % / 6 % |

Each run's growth after the first five minutes, as a least-squares slope: hds memory −0.1 to +0.7 MB/min, proxy memory
−73 to −2 MB/min (the garbage collector giving memory back), file descriptors and threads flat. The 200-player run
forwarded about 256,000 messages a minute to the browsers. Between runs, with everyone logged out, the descriptors
went back to 244 (hds) and 214 (proxy). Nothing leaked, nothing was capped, and no session was dropped.

**What the numbers say.**

- **hds** holds about 1.2 GB on its own: the static objects and mission data, loaded at start. Players add little:
  under 100 MB for 200. It uses about one thread per player.
- **The proxy** uses about 2.3 threads per player: each world session has its own receive and keep-alive threads. At
  its default cap of 500 sessions that's about 1,200 threads, which is fine on Linux, but it's the first thing to
  look at for much larger servers.
- **Proxy memory** follows the server garbage collector, which on this 16-CPU machine keeps a heap per CPU and gives
  memory back only slowly (the 50-player peak of 1.27 GB fell to 600 MB). On a small VPS with 2 to 4 CPUs it uses far
  less.
- **MySQL** needs few connections: at most 26 at 200 players, from hds's connection pool.
- **Round trips** stay under 100 ms at the 99th percentile with 200 players, including the TLS front, the proxy and
  hds's world tick. The first round trip after a session enters the world can take 2 to 3 s while the server sends
  the world.

## Chat and RPC rate limits

hds limits, per connection, how fast a player can chat and use the requests that cost the server a database round
trip. It applies to the stock client and the web client alike (the web proxy's own `--message-rate` caps the whole
WebSocket, not single kinds of request). On by default only with `MXO_ENV=production`; development and QA see no change.

| Category | RPCs | Production default |
|---|---|---|
| chat | `28` say, shout, free-text emote, team/crew/faction/room chat, `?` commands | 2 a second, burst 10 |
| tell | `29` | 2 a second, burst 10 |
| emote | `30` animated emotes | 2 a second, burst 10 |
| missions | `94` list, `98` info, `9b` accept | 3 a second, burst 15 |
| vendor | `81 0e` buy, `81 11` sell | 5 a second, burst 25 |
| marketplace | `81 24` list, `81 26` buy, `81 29` open, `81 2b` place | 3 a second, burst 15 |
| mail | `81 e5` .. `81 fe` | 3 a second, burst 15 |
| support | `81 b0` .. `81 bd` CS Assist tickets | 1 a second, burst 5 |

Each category is a token bucket: a player can send the burst at once, then the rate. Typing and clicking stay well
under it.

- **Over the limit:** the request is dropped and logged. The stock client has no "you're sending too fast" line, so
  there's no reply; an unanswered chat line or list request doesn't upset either client. The log gets one line per
  connection and category every 10 s at most:
  `[RATE] Griefer (char 1234) over the chat limit (2/s, burst 10): dropped 20 RPCs (header 28)`.
- **Sustained flooding:** 60 dropped requests within 60 s disconnect the player, as a GM `?kick` does, with the notice
  "You have been disconnected for flooding the server." and `[RATE] ... kicked: 60 dropped RPCs in 60 s` in the log.
  They can log in again; use `?mute` or `?ban` for more.

| Variable | Default | Meaning |
|---|---|---|
| `MXO_RATE_LIMITS` | `1` in production, `0` otherwise | `1` on, `0` off, `log` (count and log what would be dropped, drop nothing) |
| `MXO_RATE_CHAT`, `MXO_RATE_TELL`, `MXO_RATE_EMOTE`, `MXO_RATE_MISSIONS`, `MXO_RATE_VENDOR`, `MXO_RATE_MARKETPLACE`, `MXO_RATE_MAIL`, `MXO_RATE_SUPPORT` | the table | `<per second>,<burst>`, e.g. `MXO_RATE_CHAT=1,5` |
| `MXO_RATE_KICK_DROPS` | `60` | drops within the window that disconnect; `0` never disconnects |
| `MXO_RATE_KICK_SECONDS` | `60` | the window |

At startup the server logs the limits it runs with (`[RATE] RPC rate limits on: ...`). Checks: `RpcRateLimitsTests`,
HeadlessClient `rate-limit-chat-flood`.

## Movement checks

hds checks every position a client reports for itself and puts the player back where the server has them when the
report is impossible. It's the same correction a stunned or rooted player gets (`ControlActions.CorrectPosition`), so
both clients already handle it. On by default only with `MXO_ENV=production`; development and QA see no change.

What's impossible (world units are centimetres; horizontal distance unless noted):

- **A teleport-sized jump:** one update more than 150 m from the last accepted position.
- **Sustained speed:** distance is paid from a budget that refills at 40 m a second and holds 120 m. The run is
  16 m/s and Hyper Speed adds 45 %; a full Hyper Jump covers 80 m. A speed hack gets the burst and then the budget's
  rate at most, and once it's 150 m ahead of the server every report counts as a jump.
- **Outside the district:** more than 500 m outside the box around the district's static objects
  (`data/staticObjects_*.csv`), in any direction. Vertical movement is otherwise free: falls and Hyper Jumps climb and
  drop fast.

Legitimate teleports happen on the server, which sets the player's position: hardlines, elevators, subway cars,
`?gotopos`, mission doors, respawn, Hyper Jump landings and world changes. Whenever the server's position differs from
the last one the check accepted, it starts again from there with a full budget. A report still in flight from before
such a teleport is put back to the new spot, which is where the client already is.

The log gets at most one line per player every 10 s:
`[MOVE] Speeder (char 1234) put back: a 500 m jump in one update (limit 150 m) (12 since the last line)`.

| Variable | Default | Meaning |
|---|---|---|
| `MXO_MOVE_CHECKS` | `1` in production, `0` otherwise | `1` on, `0` off, `log` (log what would be put back, put nothing back) |
| `MXO_MOVE_TELEPORT` | `15000` | the largest single-update move, in world units |
| `MXO_MOVE_SPEED` | `4000` | the budget's refill, world units a second |
| `MXO_MOVE_BURST` | `12000` | the budget's size |
| `MXO_MOVE_BOUNDS_MARGIN` | `50000` | how far outside the district's box is still allowed |

`log` is a good first week setting on a new server: it shows whether anything legitimate trips the checks before they
act. Checks: `MovementChecksTests`, HeadlessClient `movement-speed-hack`.

## Kill experience safeguard

Retail's kill formula (`experience.ComputeExperience`) grows as 3^(level gap / 7) with no ceiling, and nothing in the
decompiled scripts or the captures bounds it. Unbounded, a level 10 character that lands the last blow on a level 79
boss (or shares a level 50 teammate's kill of one) gets 358,722,675 experience and goes straight to level 50. So hds
holds one kill to what takes the character to the start of a level N above their own. This is **our safeguard, not a
retail rule**. It only bites far outside ordinary play: no kill of an NPC up to 15 levels above, at any level from 2 to
49, is touched, and a level 50 character's kills are never held back. On by default only with `MXO_ENV=production`;
development and QA keep retail's uncapped formula.

It applies to every kill payout: open-world kills and team shares (each recipient against their own level and
experience), mission kills, and `?progression kill`. The log line when it holds a kill back:
`[COMBAT] Kill XP safeguard (MXO_KILL_XP_LEVEL_CAP): char 1234 at level 10 earned 358722675, paid 1440000`.

| Variable | Default | Meaning |
|---|---|---|
| `MXO_KILL_XP_LEVEL_CAP` | `2` in production, `0` otherwise | the most levels one kill can give; `0` or `off` turns it off |

Checks: `KillExperienceTests`, `KillSharesTests`, HeadlessClient `kill-xp-level-cap`.

## Keys

The native login protocol's RSA keys must be this deployment's own. The keys committed in the repository are dev and test
fixtures: anyone can use them to forge tickets for any account, or to read native logins. The full guide is
[SERVER-KEYS.md](SERVER-KEYS.md).

1. **Generate** the keys once, outside the repository:

   ```bash
   dotnet hds.dll --generate-keys /etc/mxo-hd/keys
   ```

   This writes `auth-server.key.xml` and `root.key.xml` (secret, mode 600) and `auth-server.pub.xml` and `root.pub.xml` (public).
   It refuses to overwrite existing keys.
2. **Configure** hds with `MXO_RSA_KEY_DIR=/etc/mxo-hd/keys`, or with `MXO_AUTH_RSA_KEY_FILE` and `MXO_ROOT_RSA_KEY_FILE`
   together for secret stores that mount files under their own names. Keep the directory readable only by the hds service
   account, mount it read-only in containers, and back it up offline. At startup hds prints the key source and fingerprints,
   never the keys.
3. **Production refuses** to start (exit code 2, before any port opens) when:
   - no keys are configured;
   - either key is a committed fixture;
   - any account still has the account key published in `SQL/reality_hd.sql`. Run `dotnet hds.dll --rekey-accounts` to fix
     that.
4. **Web-first posture (recommended):** set `MXO_BIND_ADDRESS=127.0.0.1` so auth (TCP 11000), margin (TCP 10000) and world
   (UDP 10000) stay private. Expose only the web proxy, behind TLS. Production still requires deployment keys.
5. **Stock client (optional, later):** the 7.6005 launcher trusts only the root public key baked into `launcher.exe`. To build a
   launcher for your server, run:

   ```bash
   python3 scripts/patch-client-launcher.py launcher.exe --root-key /etc/mxo-hd/keys/root.pub.xml
   ```

   Then open the native ports. The root fingerprint the script prints must match the one hds prints at startup.
6. **Rotate keys:**
   - The auth server key: `--generate-keys <dir> --server-only`, then restart. Patched launchers keep working, and players log
     in again.
   - The root key: `--generate-keys <dir> --force`, then re-patch and redistribute the launcher.
   - Account keys: `--rekey-accounts --all`.

## Upgrading the server (schema migrations)

The server upgrades the database schema itself at startup, before any listener opens. The upgrade keeps every player
and row; nothing is wiped.

**How it works:**

- The `schema_version` table records each numbered migration once: its version, name, UTC time and duration.
- The older startup checks (transactional inventory, mission persistence, character creation storage, vendor buyback,
  the account columns (`password_digest`, `gm_level`, the moderation columns) and the `account_password_resets` and
  `moderation_log` tables) still run on every start. They check before they change anything, so a database of
  any age reaches the same shape.
- Then every numbered migration the database hasn't had runs in order, under a MySQL lock, so two servers on one
  database can't both alter it.

| Version | Change |
|---|---|
| 1 | Baseline: marks the schema the startup checks produce |
| 2 | Converts every remaining MyISAM table (`users`, `data_hardlines`, `districts`, `locations`, `worlds` in a database made from `SQL/reality_hd.sql`) to InnoDB, so transactions roll back and backups are consistent |
| 3 | Creates the tables that used to appear only when a player first used the feature: `mail`, `ignorelist`, `char_recipes`, `char_death_penalty`, `world_luggables`, `local_support_tickets`, `local_bug_reports`, `local_support_comments`. A fresh database (and a backup of it) then has the whole schema from the first start. Existing tables are left alone |

The log shows the result:

```
[SCHEMA] Applying migration 2: InnoDB for every remaining MyISAM table
[SCHEMA] Database schema version 3 (applied 1, 2, 3)
```

On later starts it shows `[SCHEMA] Database schema version 3 (up to date)`.

**Upgrade procedure:**

1. Take a backup (see "Backups and restore").
2. Stop the server gracefully (see "Stopping and restarting the server").
3. Deploy the new build.
4. Optional: run the migrations alone, to see them succeed before you open the doors:

   ```sh
   dotnet hds.dll --migrate
   ```

   It applies what's pending, prints the version and exits with 0.
5. Start the server.

**Rolling back:** migrations only move forward. To go back to an older build, restore the backup you took in step 1.
With `MXO_ENV=production`, an older server refuses to start against a database that a newer server has upgraded. In
development it only logs a warning.

**For developers:** don't add schema changes to the `Ensure*` methods. Add a numbered migration at the end of
`SchemaMigrations.Numbered` in `hds/databases/SchemaMigrations.cs`. Write it so it checks before it changes anything:
a crash between the change and its `schema_version` row makes it run again.

## Deploying a fresh server (clean database bootstrap)

`SQL/reality_hd.sql` is the **development** database. It holds fixture accounts (`loluser*`, legacy MD5 passwords,
one shared RSA key), characters, crews and factions. Never deploy it to players.

For production, use the files in `deploy/`:

| File | What it is |
|---|---|
| `deploy/mysql-init/01-schema.sql` | The schema and the reference data the server reads (`data_hardlines`, `districts`, `locations`, `worlds`). No accounts, characters, crews or factions. Generated by `scripts/schema-only-sql.sh`; a unit test fails if it drifts from `SQL/reality_hd.sql`. |
| `deploy/docker-compose.prod.yml` | MySQL 8 with Docker secrets instead of passwords, and no published port. |
| `deploy/docker-compose.host-db.yml` | An optional override that publishes MySQL on `127.0.0.1` only, for when hds runs on the host. |
| `deploy/make-secrets.sh` | Writes random root and app passwords to `deploy/secrets/` (gitignored, owner-only). |
| `deploy/Dockerfile`, `deploy/docker/` | Images for hds and the web proxy, used by the compose file (see "Docker"). |
| `deploy/systemd/` | Unit files for hds and the proxy, for hosts without Docker (see "systemd"). |

**Steps:**

1. Create the secrets: `deploy/make-secrets.sh`.
2. Start MySQL:

   ```sh
   docker compose -p mxo-prod -f deploy/docker-compose.prod.yml -f deploy/docker-compose.host-db.yml up -d
   ```

   Leave out the second `-f` when hds runs in the same compose network.
3. Point the server at the database without putting the password in `Config.xml`. These environment variables override
   `Config.xml` when they're set:

   | Variable | Meaning |
   |---|---|
   | `MXO_DB_HOST`, `MXO_DB_PORT`, `MXO_DB_USER`, `MXO_DB_NAME` | Connection settings |
   | `MXO_DB_PASSWORD_FILE` | A file whose first line is the password, for example `deploy/secrets/mysql_password`. It wins over `MXO_DB_PASSWORD`. |
   | `MXO_DB_PASSWORD` | The password itself |

4. Generate this deployment's RSA keys and set `MXO_RSA_KEY_DIR` (see "Keys").
5. Start the server with `MXO_ENV=production`. On the first start it applies the migrations. The database has no
   accounts, so the seed-key check passes; players create their accounts through sign-up.

The development `docker-compose.yml` is unchanged: same container name, port, passwords and seed. It's for local
development only.

## Docker (MySQL, hds and the web proxy)

`deploy/docker-compose.prod.yml` runs the whole server: MySQL, hds and the web proxy, each with a healthcheck, a restart
policy and a graceful stop. `deploy/Dockerfile` builds the two images (targets `hds` and `proxy`) from the repository;
neither holds a key or a password.

```
                         host                                            compose network mxo (172.30.77.0/24)
browser ─https/wss─▶ Caddy/nginx ─┬─ /proxy/ws ─▶ 127.0.0.1:5175 ─▶ proxy (172.30.77.10) ─tcp/udp─▶ hds:12000/12001
                                  └─ /api/*    ─▶ 127.0.0.1:11080 ─▶ hds (account API)              hds ─▶ mysql:3306
```

**First start:**

```sh
deploy/make-secrets.sh                                           # deploy/secrets/: MySQL root and app passwords
docker compose -p mxo-prod -f deploy/docker-compose.prod.yml build
docker run --rm -v "$PWD/deploy/keys:/keys" --entrypoint dotnet mxo-hd/hds /app/hds.dll --generate-keys /keys
                                                                 # deploy/keys/: this deployment's RSA keys (see "Keys")
MXO_SITE_ORIGIN=https://play.example.org \
  docker compose -p mxo-prod -f deploy/docker-compose.prod.yml up -d
```

Keep `MXO_SITE_ORIGIN` (and any other setting below) in a `.env` file next to the compose file, or export it in the
shell that runs compose. Then point the host's reverse proxy at the two published ports, as in the Caddy and nginx
examples above: `/proxy/ws` to `127.0.0.1:5175/ws` and `/api/*` to `127.0.0.1:11080`, both with `X-Forwarded-For`.

**What the compose file sets up:**

| Service | Image | Published | Healthcheck | Stop |
|---|---|---|---|---|
| `mysql` | `mysql:8.0` | nothing | `mysqladmin ping` over TCP | 60 s |
| `hds` | `deploy/Dockerfile` target `hds` | `127.0.0.1:11080` (account API) | `GET /api/health` on the account API answers 200 | SIGTERM, `stop_grace_period` 90 s |
| `proxy` | `deploy/Dockerfile` target `proxy` | `127.0.0.1:5175` (WebSocket) | `GET /health` answers 200 | SIGTERM, 20 s |

- **Start order.** hds waits for MySQL to be healthy, and the proxy for hds. hds applies the migrations on its first
  start; a database it can't reach makes it exit with status 1, and Docker restarts it.
- **Secrets.** The MySQL passwords come from `deploy/secrets/`, the RSA keys from `deploy/keys/` (or `MXO_KEY_DIR`), all
  as Docker secrets. hds's entrypoint copies them for the unprivileged `app` user it runs as, since a bind-mounted file
  keeps its host owner and mode.
- **Ports.** hds's native ports (auth 12000, margin 12001, world 12001/udp in the container) aren't published: players
  use the web client. The proxy refuses the stock client's default ports, which is why the container uses others.
  Offering the stock client as well means running hds on the host (see "Keys", step 5).
- **Client addresses.** The host's reverse proxy reaches both containers from the network's gateway (`172.30.77.1`).
  The proxy believes its `X-Forwarded-For` (`MXO_PROXY_TRUSTED_PROXIES`), and so does the account API
  (`MXO_SIGNUP_TRUSTED_PROXIES`, below), so sign-up and login limits count per player, not per gateway. hds's auth
  believes the forwarded login address (`F0`) only from the proxy's fixed address (`MXO_AUTH_TRUSTED_PROXIES`). If that
  subnet is taken on your host, set `MXO_DOCKER_SUBNET`, `MXO_DOCKER_GATEWAY` and `MXO_DOCKER_PROXY_IP` together.
- **Logs.** hds writes `ServerLog.txt` and its other logs to the `hds_logs` volume (`/var/log/mxo-hd`), rotated as in
  "Server logs and rotation". Console output goes to Docker's log, capped by the `json-file` options (5 × 50 MB for
  hds, 5 × 20 MB for the proxy): `docker compose -p mxo-prod -f deploy/docker-compose.prod.yml logs -f hds`.
- **Proxy memory.** The proxy image sets `DOTNET_GCDynamicAdaptationMode=1`: .NET's server garbage collector then sizes
  its heaps to the load (DATAS) instead of keeping one per CPU. With 50 players on a 16-CPU host the proxy held 309 MB
  instead of 1023 MB (growing to 1.28 GB), at the same round trips and about half a percent more of one CPU. The systemd
  unit sets the same; set it yourself if you run the proxy another way.
- **Console.** hds keeps its standard input open, so console commands work:
  `docker attach mxo-prod-hds-1`, type for example `announce Back in 5 minutes` or `ban Griefer 7d botting`, and detach
  with Ctrl-P Ctrl-Q (Ctrl-C would stop the server, gracefully).
- **Stopping.** `docker compose ... stop` (or `down`) sends SIGTERM: hds runs the graceful shutdown ("Stopping and
  restarting the server") and exits once everyone is saved. Raise `MXO_STOP_GRACE_PERIOD` above
  `MXO_SHUTDOWN_GRACE_SECONDS` plus the save if you set a grace period.
- **Upgrading.** Back up, `git pull`, then `docker compose ... up -d --build`. Compose stops the old hds gracefully,
  and the new one migrates the database on start.
- **Backups.** `MXO_DB_CONTAINER=mxo-prod-mysql-1 scripts/backup-db.sh` (see "Backups and restore").

| Setting (compose environment) | Default | |
|---|---|---|
| `MXO_SITE_ORIGIN` | none (the proxy refuses to start) | the site's origin, e.g. `https://play.example.org` |
| `MXO_KEY_DIR` | `./keys` (next to the compose file) | holds `auth-server.key.xml` and `root.key.xml` |
| `MXO_DB_NAME`, `MXO_DB_USER` | `reality_hd`, `mxo` | |
| `MXO_SHUTDOWN_GRACE_SECONDS` | `0` | warning time before the save on a stop |
| `MXO_STOP_GRACE_PERIOD` | `90s` | how long Docker waits before it kills hds |
| `MXO_SIGNUP_TRUST_CF`, `MXO_TURNSTILE_SECRET` | off, none | as in "Account API" |
| `MXO_PROXY_HOST_PORT`, `MXO_API_HOST_PORT` | `5175`, `11080` | the host ports (on `127.0.0.1`) |
| `MXO_DOCKER_SUBNET`, `MXO_DOCKER_GATEWAY`, `MXO_DOCKER_PROXY_IP` | `172.30.77.0/24`, `.1`, `.10` | the compose network |
| `MXO_IMAGE_PREFIX`, `MXO_IMAGE_TAG` | `mxo-hd`, `latest` | image names |

hds's account API also takes `MXO_SIGNUP_TRUSTED_PROXIES` outside Docker: a comma list of reverse-proxy addresses (besides
loopback) whose `X-Forwarded-For` names the caller (its last entry), and whose `CF-Connecting-IP` is believed with
`MXO_SIGNUP_TRUST_CF=1`. Without it the API counts every request against the peer address, as before.

## systemd (without Docker)

`deploy/systemd/` has a unit for each process, `mxo-hds.service` and `mxo-proxy.service`, plus example settings files.

```sh
sudo useradd --system --home /opt/mxo-hd --shell /usr/sbin/nologin mxo
dotnet publish "hds/Hardline Dreams MxO server.csproj" -c Release -o /opt/mxo-hd/hds
dotnet build tools/HeadlessClient -c Release -o /opt/mxo-hd/vendor
dotnet publish web/proxy -c Release -o /opt/mxo-hd/proxy -p:VendorDir=/opt/mxo-hd/vendor/
sudo install -d -m 700 /etc/mxo-hd/secrets /etc/mxo-hd/keys      # the DB password file and the RSA keys, root-owned
sudo cp deploy/systemd/hds.env.example /etc/mxo-hd/hds.env          # then edit both
sudo cp deploy/systemd/proxy.env.example /etc/mxo-hd/proxy.env
sudo cp deploy/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now mxo-hds mxo-proxy
```

- The secrets are `LoadCredential=` files: `/etc/mxo-hd/secrets/mysql_password`, `/etc/mxo-hd/keys/auth-server.key.xml`
  and `root.key.xml`. They can stay root-only; systemd hands the service its own copies (systemd 250 or later).
- `systemctl stop mxo-hds` sends SIGTERM, the graceful shutdown. `TimeoutStopSec=90` must stay above
  `MXO_SHUTDOWN_GRACE_SECONDS` plus the save.
- Logs go to `/var/log/mxo-hd` (`LogsDirectory=`) and the console output to the journal (`journalctl -u mxo-hds`).
- The units are hardened (`ProtectSystem=strict`, `NoNewPrivileges`, a private `/tmp`); hds can write only its log
  directory.
- The example settings keep every port on loopback and give hds non-default native ports, which the proxy requires.

## Backups and restore

**Taking backups.** `scripts/backup-db.sh` writes a consistent, compressed dump while the server runs. It uses
`mysqldump --single-transaction`; every table is InnoDB after migration 2. It writes
`backups/<db>-<UTC time>.sql.gz` plus a `.sha256` file. It keeps the newest 14 backups and deletes older ones, and it
never keeps a dump that's truncated. It reads the MySQL root password inside the container, from
`MYSQL_ROOT_PASSWORD` or `MYSQL_ROOT_PASSWORD_FILE`, and never prints it.

```sh
MXO_DB_CONTAINER=mxo-prod-mysql-1 MXO_BACKUP_DIR=/srv/mxo/backups scripts/backup-db.sh
```

| Variable | Default | |
|---|---|---|
| `MXO_DB_CONTAINER` | `mxo-hd-mysql` | The MySQL container. Set it to empty to use the local `mysqldump` with `~/.my.cnf`. |
| `MXO_DB_NAME` | `reality_hd` | The database to back up |
| `MXO_BACKUP_DIR` | `./backups` | Where the backups go |
| `MXO_BACKUP_KEEP` | `14` | How many of the newest backups to keep |
| `MXO_BACKUP_COPY` | unset | A command that gets the finished file as its last argument, for the off-host copy |

**Schedule it**, for example nightly from cron:

```
15 4 * * * cd /srv/mxo-hd && MXO_DB_CONTAINER=mxo-prod-mysql-1 MXO_BACKUP_DIR=/srv/mxo/backups MXO_BACKUP_COPY=/usr/local/bin/mxo-offsite scripts/backup-db.sh >> /var/log/mxo-backup.log 2>&1
```

`/usr/local/bin/mxo-offsite` is a two-line script you write, which gets the file as `$1`, for example
`rclone copy "$1" offsite:mxo-backups` or `aws s3 cp "$1" s3://your-bucket/mxo/`.

**Keep a copy off the host.** A backup on the same disk as the database doesn't survive losing that disk or host. Copy
each backup to another machine or to object storage with `MXO_BACKUP_COPY`, or with a separate `rsync` job. Keep at
least a week there too, and check now and then that new files keep arriving.

Also take a backup by hand before every upgrade (see "Upgrading the server").

**Restoring.** Stop the server gracefully first, then:

```sh
scripts/restore-db.sh backups/reality_hd-20261203T041500Z.sql.gz --database reality_hd --force
```

The script:

- checks the `.sha256` file and the gzip before it changes anything;
- creates the database if it's missing;
- refuses a database that already has tables unless you pass `--force`.

Then start the server. Migrations bring an older backup up to the current schema.

**Rehearse restores.** A backup you've never restored is a guess. Restore the latest backup into a scratch database
and compare it with the live one. Do this once a month and after you change the backup setup:

```sh
scripts/restore-db.sh backups/<latest>.sql.gz --database mxo_restore_check
# compare table row counts (or CHECKSUM TABLE) between reality_hd and mxo_restore_check, then drop mxo_restore_check
```

## Server logs and rotation

The server appends to `ServerLog.txt`, plus `DebugLog.txt`, `PacketLog.txt` and the other optional logs, in its
working directory. With `MXO_ENV=production`, a log that reaches 100 MB moves to `ServerLog.txt.1`. Older files shift
to `.2`, `.3` and so on, and 5 are kept. Outside production there's no rotation by default, as before.

| Variable | Default | Meaning |
|---|---|---|
| `MXO_LOG_MAX_MB` | `100` in production, `0` otherwise | The size at which a log rotates. `0` turns rotation off. |
| `MXO_LOG_KEEP` | `5` | How many rotated files to keep per log |

If you'd rather use the system's `logrotate`, set `MXO_LOG_MAX_MB=0` and use `copytruncate`: the server reopens the
file for every batch it writes.
