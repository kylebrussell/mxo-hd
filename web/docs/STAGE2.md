# Stage 2: smart proxy, into the world

**Result: the full loop works end to end against a disposable mxo-hd server.**

The browser page (`play.html`) goes through a local proxy and:
1. logs in;
2. lists the account's characters and selects one;
3. loads the `.metr` world the server names in RPC `06`;
4. sends `05` and spawns at the position in the server's self-view creation;
5. walks, sending its position as `03` self-view updates at 10 Hz;
6. sees the server confirm that position in three independent ways, plus a reconnect check.

How the position was confirmed, in the e2e run of 2026-11-24 (`play.html?e2e=relog`, pass):

| Check | Value |
|---|---|
| World from RPC `06` | `resource/worlds/final_world/slums_barrens_full.metr` (env `bluesky2`) |
| Spawn from the self-view creation (`Position`, 3 × f64) | 17020, 495, 2693, the seeded row, on the street and at pavement height |
| Client walked to | 17620, 495, 3093 (23 position updates) |
| **Relayed by the server** to another character (WebWatcher, view 31) | 17620, 495, 3093: Δ 0, all 23 updates relayed |
| **Server's own `?sector` answer** from its stored position | `Sector 1/915 slums_476_0: Mara … Nav: outdoor region 15 polygon 0 floor 400` |
| **Saved by the server** (`?save`, then the `characters` row in the disposable DB) | 17620, 495, 3093: Δ 0 |
| **Log out, wait for the release, log in again:** the new spawn | 17620, 495, 3093: Δ 0 |
| Problems the session layer flagged (corrupt packets, RPC counter gaps) | none |

More results:
- **Yaw:** the yaw the server stores matches what the client sends. A walk heading of -135° went out as byte 160 and was saved as `rotation` 160.
- **Two browser tabs:** each tab holds its own proxy session. WebScout, in one tab, sees WebRunner, in the other, move: "nearby WebRunner at 17420, 495, 2893 (moved 0.3 s ago)". That is the server relaying one browser client's position to another.

Timings on loopback:
- login, margin load and UDP session together take about 60–150 ms;
- loading 49 sectors around the spawn (717k triangles) takes about 2.2–2.7 s;
- reconnecting to the spawn takes 153 ms once the server has released the character.

## Architecture

```
browser (play.html, src/play.ts)                      proxy (proxy/, .NET 8)                     mxo-hd (disposable)
  ProxyClient  ── WebSocket, JSON ──►  /proxy/ws ──►  BrowserSession ── TCP auth ──────────────►  AuthServer
  (src/net/client.ts)                 (vite proxies    │  AuthLogin, MarginSession, WorldSession ─ TCP margin ──►  MarginServer
  protocol.ts: builds 03/04 records,   to :5175)       │  (HeadlessClient: Twofish, MD5, RSA,  ─ UDP world ───►  WorldServer
  decodes 06, chat, creations,                         │   CRC, seq/acks/ack bits, resets, 5 s keepalive)
  relayed movement                                     └─ dev: DevServer (throwaway DB + server), Observer
```

- **The proxy owns the transport.** It handles the legacy crypto, the UDP session (sequence numbers, acks, ack bits, resets), the 5 s keepalive and the margin connection that has to stay open. All of this comes from mxo-hd's `tools/HeadlessClient` (`AuthLogin`, `MarginSession`, `WorldSession`), used as a **binary**: `npm run proxy:vendor` copies its existing build output into `.local/` (gitignored). Nothing is built or run inside mxo-hd.
- **The browser owns game semantics.** It builds client records (`05`, `0c 01`, chat and `?commands`, the `03` self-view update) and decodes server records: `06` world load, system chat, creation `Position`, and relayed state updates (`src/net/protocol.ts`, 9 unit tests). The proxy passes RPC records and `03` view lists through as hex. That keeps the protocol knowledge testable in TS and the proxy thin.
- **Messages.** Browser to proxy: `login`, `select`, `rpc{hex}`, `view{hex}`, `logout`. Proxy to browser: `hello`, `auth{characters}`, `margin`, `udp`, `rpc{src,n,hex}`, `view{src,hex}`, `creation{view,goid,name,attrs}`, `problem`, `error`.
- **WebSocket, not WebTransport.** On loopback, TCP's head-of-line blocking doesn't matter, and some server packets exceed the WebTransport datagram size anyway (NETWORKING.md). WebTransport *streams* stay an option for remote play.

## Isolation: what this touched and what it didn't

- **mxo-hd: not modified.**
  - Read-only use: `SQL/reality_hd.sql` (the throwaway schema), `scripts/throwaway-db.sh` (to drop one leftover database), and its existing build output, copied into `.local/`.
  - No server change was needed, so there is no proposal.
- **Disposable server only.**
  - `DevServer` uses HeadlessClient's own harness: `ThrowawayDatabase` makes `mxotest_web_<random>` in the `mxo-hd-mysql` container via `docker exec`, and `ServerInstance` runs `.local/hds/hds.dll` with OS-assigned ports on 127.0.0.1, working directory `%TEMP%\mxo-headless\<id>`.
  - Ports this run: auth 50519, margin 50520, world 58580. The proxy refuses 10000–10002, 11000, 3306 and 55557 for both the disposable server and `--server` targets unless `--allow-default-ports` is passed.
  - Accounts are seeded in the throwaway database only: `webrunner` (WebRunner 4101, WebScout 4102) and `webwatcher` (WebWatcher 4201). Their key and RSI rows are copied from the schema dump's template rows *in that database*, as the harness does. The shared `reality_hd` database, its accounts and TheNeo were never read or written.
  - The QA instance on the default ports was never contacted. No credentials were printed.
- **Cleanup.**
  - `POST /dev/shutdown` (or Ctrl+C) stops the server and drops the database. Verified: no `mxotest_web_*` left and the server process gone.
  - A hard kill leaves both behind: it happened once and I dropped that database by hand. `--drop-leftovers` drops only `mxotest_web_*` at the next start.
- **No game assets in the repo.**
  - The world loads from the install at runtime, as in Stage 0.
  - Screenshots show game textures, so they are kept outside the repo, in the session notes folder (`stage2-evidence/`), and not committed.

## Run it

```
npm install
npm run proxy:vendor      # copy ../mxo-hd build output into .local/ (build mxo-hd first if it's missing)
npm run proxy:build
npm run proxy             # disposable server + throwaway DB + WebWatcher observer, proxy on 127.0.0.1:5175
npm run dev               # then open http://127.0.0.1:5174/play.html  (MXO_INSTALL in .env.local, as Stage 0)
```

- **Playing:** log in as `webrunner` (any password), pick a character, click the view, walk with WASD.
  - The HUD shows the spawn, your position, what WebWatcher sees, the server's `?sector` answer and, after **?save + DB**, the saved row.
- **End-to-end check:** `play.html?e2e` runs the loop with a scripted walk and writes the result to `window.mxoPlay.state.e2e`. `?e2e=relog` adds the logout and login check, which takes about 45 s because the server holds the character for 30 s.
- **Stopping:** `curl -X POST http://127.0.0.1:5175/dev/shutdown`.
- **Dev-only evidence routes:** `/dev/position?handle=`, `/dev/log?q=` (server output) and `/dev/observer`. They only exist with the disposable server.
- **Tests:** `npm test` runs 29 unit tests on synthetic data: the 20 from Stage 0 plus 9 protocol tests. The e2e above needs Docker and the install, so it stays a manual or browser-pane run.

## Gaps (what Stage 2 doesn't do)

- **No avatars.**
  - Neither your character nor others are drawn; players and NPCs appear only in the HUD, with positions from creations and relayed updates. That's Stage 3.
- **No ground or collision.**
  - Walking keeps the spawn height, and walls are walk-through (one screenshot stands on a railing).
  - **The server accepts any position:** during development a bug sent a walk from (0, 495, 0) across the district at 10 Hz and every update was stored. Movement validation would be a server-side hardening item, not a client need.
- **Movement from other clients is decoded by search.**
  - `03` view updates carry no lengths, so the client finds `<view> 01 <flags> …` in the raw list.
  - That works for player state parts with a position, but it is a heuristic. Proper parsing needs per-object schemas (hds `CurrentViewSchemas`, Stage 4).
  - View deletes aren't tracked.
- **No logout or jack-out.**
  - Closing the socket drops the sessions. The server keeps the character "in use" until 30 s of UDP silence, so the page retries character select every 5 s with a message.
  - The real 30 s jack-out (RPC flow in `TeleportHandler`) isn't implemented.
- **One world load per session.** A mid-session `06` (hardline travel, district change) isn't handled, and only the Slums has been entered.
- **Margin character data isn't used.** Inventory, abilities and contacts arrive at the proxy but aren't forwarded. Character creation isn't exposed either.
- **Yaw direction not checked against retail.** The byte mapping (0 = +Z, 256 steps per turn, increasing towards +X) round-trips through the server, but its direction hasn't been compared with what the retail client shows.
- **Security is dev-grade.**
  - The proxy binds 127.0.0.1, checks the WebSocket origin and is reached through Vite's same-origin `/proxy`.
  - Remote play needs WSS and a real session token in the proxy, which would also close the charId-only UDP binding (NETWORKING.md).
- **The proxy depends on harness code.**
  - It uses HeadlessClient as a library, and the poll loop copies snapshots every 10 ms. That's fine for a few players, not for many.
  - Long term, extract the session classes, or reimplement them with an event API.
  - `--server host:auth:margin:world` (non-dev mode) exists but was only exercised against the disposable server.

## Next steps

1. **Stage 3 (characters):**
   - decode `.moa`/`.mga`/`.ska`/`.ana`;
   - draw your own avatar at the server position and others from creations and relayed updates;
   - assemble appearance from the creation's RSI attributes.
2. **Stage 4 groundwork:**
   - parse `03` lists with hds's per-goid schemas instead of searching;
   - interpolate other players;
   - handle view deletes;
   - ground height and collision from `.nav`. The server already reports the nav floor in `?sector`, so its nav mesh is a ready reference.
3. **Session lifecycle:** jack-out and logout, district changes (`06` mid-session), forwarding margin data, character creation.
4. **Proxy hardening for remote play:** WSS, session tokens, one UDP socket per player (already true), metrics, and an event API instead of polling.
