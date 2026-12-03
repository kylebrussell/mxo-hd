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
