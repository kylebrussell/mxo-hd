# Hosting mxo-hd

Operator notes for running the server for real players. Each section is owned by the lane that wrote it; add yours as
its own section.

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
4. It stops the world threads, so no autosave or idle reap races the final pass, then world traffic (UDP and margin).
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
