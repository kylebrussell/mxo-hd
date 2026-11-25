# Server proposals for mxo-hd

The browser client doesn't modify mxo-hd. Server changes that would help it, or that its testing exposed, are written
up here so they can be routed to the mxo-hd maintainers. None of them is required for the browser client to work.

## 1. Validate client movement (hardening)

**What:** check self-view position updates (`03` lists from the client, `02 00 01 <flags> [yaw] xyz`) before accepting
them. Reject or clamp an update when:
- the distance from the last accepted position exceeds what the character's current movement mode allows in the
  elapsed time (run speed, plus a tolerance for latency and jumps; hyperjump and teleport set their own limits);
- the target is outside the district bounds or off the navmesh by more than a tolerance (the server already has
  the nav data: `?sector` reports the region, polygon and floor).

On a reject, the server would send the client its authoritative position back (the same position resync it uses after
teleports) instead of storing the update.

**Why:** today the server accepts any position at any speed. During Stage 2 a client bug sent a walk from
(0, 495, 0) across the Slums at 10 Hz; every update was relayed to other players and saved to the `characters` row.
A browser client is easy to script, so this matters more once browser players exist, but it applies to the retail
client too.

**Evidence:** `docs/STAGE2.md` (Gaps: "The server accepts any position"). Reproduce with any client that sends a self-view
update with a position 1,000 units from the last one: `?sector` and the saved row both show the new position.

**Scope:** server only, in the self-view update handler. The browser client needs no change; it will handle the resync
like the retail client.

## 2. Release a character promptly when its client disconnects (quality of life)

**What:** when the margin TCP connection of a session closes, or a client sends a logout, release the character at once
instead of waiting for 30 s of UDP silence.

**Why:** a page reload in the browser leaves the character "already in use" for up to 30 s; the browser client works
around it by retrying character select every 5 s (`src/play.ts`). The retail client hits the same wait after a crash.

**Evidence:** `docs/STAGE2.md` (Gaps: "No logout or jack-out"); reconnect took 153 ms once released, versus up to 30 s
before.

**Scope:** server session lifecycle. Low risk if the release goes through the same path as the UDP reap.

## 3. Play a withdraw move when a withdraw round succeeds (combat presentation)

**What:** when a Withdraw round succeeds, pick its exchange from the interlock database's `Withdraw` group (48 moves,
e.g. `Withdraw Sideroll SS/SP/SD`) instead of an ordinary "dodged" exchange.

**Why:** the client plays whatever move the server names, so the withdraw looks like a normal dodge today.

**Evidence:** `docs/STAGE6.md` (live fight 2, a withdrawal, decoded byte for byte; move ids checked against
`combat_animations.json`).

**Scope:** server move selection only; no protocol change.
