# Networking: getting a browser to the emulator

Browsers can't open raw UDP or TCP sockets. They have WebSocket (reliable, over TCP), WebTransport (HTTP/3 streams,
plus datagrams of about 1,200 bytes), and WebRTC data channels. The emulator (`mxo-hd/hds`) speaks the retail
protocol: TCP auth, TCP margin and UDP world. This page summarises what the browser path has to reproduce. All
citations are paths in `C:\Users\russe\Developer\mxo-hd`, read-only. The most useful reference is
`tools/HeadlessClient` (`AuthLogin.cs`, `MarginSession.cs`, `WorldSession.cs`, `WireFormat.cs`), a working C# client
for all three stages.

## Servers

| Server | Transport | Default port | Source |
|---|---|---|---|
| Auth | TCP | 11000 (`MXO_AUTH_PORT`) | `hds/utils/NetworkBind.cs:17-24`, `hds/auth/AuthServer.cs` |
| Margin (character select and load) | TCP | 10000 (`MXO_MARGIN_PORT`) | `hds/margin/MarginServer.cs` |
| World | UDP | 10000 (`MXO_WORLD_PORT`) | `hds/world/WorldServer.cs:143-146` |

All three bind `MXO_BIND_ADDRESS` (default any). The ports in `Config.xml.dist` are not read. The world list carries
no address: the client gets the host from `autoexec.cfg` (`docs/CLIENT-SETUP-PLAN.md:24-31`).

TCP framing works like this:
- A body shorter than 0x80 bytes has a 1-byte length prefix.
- A longer body has a big-endian `u16 0x8000|len` prefix.
- **Neither TCP server reassembles frames.** Each `Read()` is treated as exactly one message
  (`hds/auth/AuthClientSession.cs:37-44`, `hds/margin/MarginClient.cs:89-114`, 2048-byte margin buffer).

## Handshake: what the client sends and receives

### Auth (TCP 11000)

| # | Dir | Opcode | Content |
|---|---|---|---|
| A1 | C→S | `06` | Get public key |
| A2 | S→C | `07` | 1024-bit RSA key (e = 17) plus an RSA/MD5 signature from a root key (`hds/auth/AuthHandler.cs:94-132`) |
| A3 | C→S | `08` | Auth request: an **RSA-OAEP(SHA-1)** blob holding the client-chosen Twofish key and the username (`AuthHandler.cs:154-213`) |
| A4 | S→C | `09` | Challenge: 16 zero bytes, **Twofish-CBC** under the client key |
| A5 | C→S | `0A` | Challenge response: Twofish-CBC of **MD5**(challenge) plus the password. The server checks MD5(password) against `users.passwordmd5` (`AuthHandler.cs:224-293`) |
| A6 | S→C | `0B` | Characters, worlds, and a signed **ticket** that carries the account's 768-bit RSA public key and, Twofish-encrypted, its private exponent (`AuthHandler.cs:295-415`). The error variant is sent without a length prefix (`AuthHandler.cs:418-426`) |

### Margin (TCP 10000)

After the certificate exchange, every packet is Twofish-128-CBC with a fixed key compiled into the server, plus a
CRC32 header (`hds/utils/encryption/MarginEncryption.cs`).

| # | Dir | Opcode | Content |
|---|---|---|---|
| M1 | C→S | `01` | Cert connect (plaintext) with the ticket. **The signature is not verified** (`MarginClient.cs:733`) |
| M2 | S→C | `02` | Session Twofish key and IV, RSA-OAEP under the account's 768-bit key. The key is always the fixed key |
| M3–M8 | both | `03`, `04`, `06`, `07`, `08`, `09` | Ack and challenge steps (contents ignored), then the login reply with universe ids (`MarginClient.cs:687-711`, `hds/world/Structures/HardlineRegistration.cs:22-27`) |
| M9 | C→S | `0f` | LoadCharacter, charId plus a 190-byte body (`MarginSession.cs:81-94`) |
| M10 | S→C | `10` × N | Character data chunks: background, inventory, abilities, hardlines, contacts, MOTD… up to an "is last" flag (`MarginClient.cs:539-655`) |
| M11 | S→C | `11` | "UDP session established". Sent **asynchronously** once the world sees the first UDP packet, so **margin must stay open** (`hds/margin/MarginServer.cs:121-132`) |

### World (UDP 10000)

- **Datagram:** `01 ‖ IV(16) ‖ Twofish-CBC(fixed key)` of
  `[CRC32][u16 len][u32 time][u32 BE seq word: own seq 12b | ack 12b | 8 ack bits][payload][pad]`
  (`hds/utils/encryption/WorldEncryption.cs:37-137`). The first byte `0x00` means plaintext.
- **Payload:** `[flags u8][f32 sim time if 0x80]`, then either a `03` view section (object state, which carries no
  lengths) or a `04` RPC section (`04 <blocks>`, then per block a `BE u16` counter and a count, then length-prefixed
  1- or 2-byte opcodes; `hds/world/Client/MPM/Protocol04Manager.cs:22-72`).

The minimum sequence to reach a spawned, moving character is:

1. W1, C→S: plaintext session open: `00`, 10 unknown bytes, `u32 charId`. **It is not authenticated: the charId alone
   binds the endpoint** (`MultiProtocolManager.cs:181-192`).
2. W2/W3, S→C: five raw `…05` acks, then M11 on margin.
3. W4, S→C: world setup RPCs:
   - `06` load world (the `.metr` path, the same file this spike renders)
   - `3a 05` settings
   - attributes, abilities, faction, crew, friends (`hds/world/Client/RpcHandlers/PlayerHandler.cs:122-251`)
4. W5, C→S: acks (`02`) for non-ack-only packets. Don't ack the ack-only ones, or the two sides ping-pong.
5. W6, C→S: RPC `05` CLIENT_SPAWN_READY.
6. W7, S→C: the `03` self-view creation, which spawns the player.
7. W8, C→S: RPC `0c 01` LoadingComplete; `81 48` (which returns `81 49`, the feature list) is optional.
8. W9, C→S: movement as a `03` view-2 update:
   `02 03 02 00 01 <flags> [action] [yaw u8] [x y z f32] 00 00` (`hds/world/Client/MPM/SelfViewUpdate.cs:6-121`).
9. W10, C→S: keepalive ack every 5 s.

Timers:
- The server drops a client after **30 s** of silence (`hds/world/WorldThreads/ViewVisibleThread.cs`).
- RPC resends happen every 500 ms, up to 60 tries (`SequencedMessage.cs:38-44`).
- Flushes are coalesced into 50 ms windows.

## What a proxy must preserve

- **One stable UDP source port per player.** World sessions are keyed by the source `ip:port` string
  (`hds/world/WorldServer.cs:73-89`). A new port mid-session creates a new client with counters reset to zero.
- **Message boundaries 1:1.** One browser message maps to one TCP frame write or one datagram. Don't coalesce; use
  `TCP_NODELAY`.
- **Margin TCP stays open for the whole world session.** A session that loads a character but never opens UDP seems
  to keep that character "in use" until the server restarts (inferred from `MarginServer.cs:134-148`; not tested).
- **Some server packets exceed 1,300 bytes** (`WorldPacket.cs:18,36-50`). WebTransport *datagrams* can't carry them,
  so use WebSocket or WebTransport *streams*.
- **No IP checks:** a proxy on loopback works, and hds can bind `127.0.0.1` behind it.

## Crypto the browser would need if it spoke the native protocol

| Primitive | Where used | In WebCrypto? |
|---|---|---|
| RSA-OAEP/SHA-1, 1024-bit, e = 17 (encrypt) | A3 | Yes in principle (e = 17 untested). A BigInt fallback is trivial |
| RSA PKCS#1 v1.5 + MD5 (verify) | A2, A6 | No, but the client never has to verify |
| **Twofish-128-CBC** | Everything after A3 | **No.** Needs JS or WASM (about 300 lines) |
| **MD5** | A5 | **No.** Needs JS or WASM |
| RSA-OAEP decrypt with only n and d (768-bit) | M2 | Effectively no. Use BigInt modPow plus MGF1, or hard-code the fixed key |
| CRC-32 | Margin and world | Trivial in JS |

The margin and world key is a constant in the open-source server, so this layer gives no confidentiality on its own.
Real transport security has to come from TLS (WSS or HTTPS/3) between the browser and the proxy.

## Options compared

| | **(a) Proxy in front of unmodified hds** | **(b) Browser endpoint inside hds** |
|---|---|---|
| hds changes | None | Large: world send/receive is tied to a UDP `Socket`/`EndPoint` (`WorldClient.cs:15-17,139-156`); margin writes to a `NetworkStream` in about 10 places; auth is a NetCoreServer TCP session |
| Risk to the parity work | None. Runs beside the server | High. Touches the transport and threading (`Store.currentClient`, `processLock`) that another session is actively changing |
| Browser crypto | "Dumb pipe": Twofish, MD5, CRC and BigInt RSA in the browser. **"Smart proxy": none** | None needed (could add a session token) |
| Reliability and timers | Smart proxy keeps seq, acks, resends and the 5 s keepalive server-side, so background-tab timer throttling can't get a player reaped | Must be re-implemented for a WebSocket transport |
| Latency | One extra hop on loopback or LAN (under 1 ms); WSS over the internet costs the same TCP head-of-line blocking as (b) | Same transport choices |
| Head start | `tools/HeadlessClient` already implements auth, margin and world sessions with acks, ack bits, resets and keepalive | — |

**Recommendation: (a) as a smart proxy.**

- **How:** reuse the `tools/HeadlessClient` session classes as a small .NET service. For each browser session it opens
  the auth and margin TCP connections and a dedicated UDP socket. Toward the browser it exposes **decrypted**
  `03`/`04` payloads over WSS (later WebTransport streams), plus a JSON control channel for login and character select.
- **Benefits:**
  - The browser needs no legacy crypto.
  - The native timing stays in a process with reliable timers.
  - hds stays untouched.
  - The proxy is also the natural place for a real session token, which closes the charId-only UDP binding for
    browser players.
- **Revisit (b) only if** per-session proxy state becomes an operational problem.

## Prototype status

There is no network prototype in this spike. It wasn't cheap to do safely: a real test means logging in against the
emulator that another session is using for native QA, and that work is explicitly off-limits here. The smart proxy
amounts to wrapping existing, tested C# (`AuthLogin`, `MarginSession`, `WorldSession`) behind a WebSocket listener.
It is the first networking milestone in the roadmap in FEASIBILITY.md.
