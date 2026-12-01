# Releasing a character at the end of a session

A character is released as soon as its session ends cleanly, so the same character can be selected again straight away. Only a session that just goes silent keeps the 30 s reap.

## What retail did

- **The quit is the last world message.** In the retail captures that end with a quit (`luizoe_old_sniffer` Recursion and Unknown, and nine `crashover2k_afterwhoruneo` sessions), the client's `80 fe 00` is its last world message. The server's traffic stops within the same second, and in four of them nothing at all follows. The retail server therefore ended the session on the quit, with no idle wait.
- **The native client has nothing else to send.** In our own native QA logs, the 7.6005 client closes its margin TCP connection right after the UDP session is set up: "Margin Client Disconnected" follows "Establish UDP Session Reply for CharID:110". So a margin close cannot signal a logout. In the world, the native client only talks UDP, and the protocol has no disconnect message. A client that crashes or is closed without jacking out simply goes silent.

## The server

- **The quit releases the character.** On a confirmed quit, `TeleportHandler.processGameFinish` stops the client (`ReleaseAfterQuit`, since 6ea9f0b05). The view thread's next pass, every 0.5 s, runs the ordinary reap: trade, combat and mission cleanup, offline status, the margin's in-use entry, and the views on other players.
- **A relog in that half-second gap is no longer refused.** The margin's `TryClaimCharacter` now waits up to 3 s (`MarginServer.ReleaseWaitMilliseconds`), but only while every world client holding the character ended cleanly (`WorldServer.IsReleasingCharacter`, `WorldClient.EndedCleanly`). The old session's cleanup still finishes before the new one starts.
- **A silent session is unchanged.** It is refused at once and released by the 30 s idle reap.

## The web proxy

On `deselect`, `logout` or a closed WebSocket, the proxy (`web/proxy/BrowserSession.cs`) now ends a world session the way the native client does. It sends `80 fe 00` unless the browser already did, waits for the server's `80 fd` (resending once if needed), and then closes. Before this, those three paths dropped the UDP session without a quit, so the character stayed in use until the 30 s reap.

`web/docs/SESSION.md` measured 31.5 s after a proper jack-out on 11-25 at 00:22. The server fix 6ea9f0b05 landed at 01:09 the same day.

## Tests

- **Headless `session-release-relog`:**
  - a full 30 s jack-out (`80 fc 02` … `80 fd`, `80 fe 00`), then the same character logs in again: selected after 0.44–0.52 s;
  - the proxy's quit with no countdown, then a relog: 0.36–0.44 s;
  - a silent drop, then a login 1 s later is still refused as already in use.
- **Unit tests:** `MarginSessionLifecycleTests` shows that a cleanly ended session is waited for, a silent one is refused at once, and a stuck clean end still answers in use after the bounded wait.
- **Native:** the NativeQa mode `session-release-relog` covers jacking out and then selecting the same character with no wait.
