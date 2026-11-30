Run `dotnet tools/HeadlessClient/bin/Release/net8.0/HeadlessClient.dll --mission-sweep --parallel 8 --logs <output>` after building Release.
Each mission gets a minute per phase (at least four phases, so 240 s), plus its hold-outs and its longest scheduled arrival.
The sweep reads every XML in `data/missions`, isolates each mission, and continues after failures.
Checkpoint polls (`ScalarAsync` with one plain SELECT) share one long-lived `docker exec -i mysql` per disposable
database; other SQL still runs as its own `docker exec`. A poll costs about 3 ms instead of about 270 ms.
Earlier mission receipts, level 50, loaded combat abilities and entry tickets are fixture setup; the selected receipt is earned.
PASS requires all required objectives, a completion summary, one selected receipt and no active completed payload.
`mission-sweep.csv` is the mission table; `counts.md` groups failures by class. Both update during the run.
Movement and weaken commands accelerate testing; headless passes do not establish native rendering, picking or collision.
Use before/after complete sweeps for shared fixes; Claude checks three to five representative missions per class.
Set `MXO_QA_MISSION_ID` and use NativeQa mode `mission-catalog-sample` to check any catalog mission through the ordinary UI.
Native samples: 1205 (escort elevator), 104101 (three followers), 102301 (lobby cars), 2201 (props); complete normally once.
Claude owns the native client lock, character reset and merge.
The baseline uses assisted street travel; native samples establish visible doors, walking and picking.

### Baseline and harness stalls

On master `881c08cf` (2026-11-29) the full sweep at `--parallel 8` passed 423 of 469 missions:
other 15, lobby car 9, elevator 8, prop placement 6, NPC role placement 5, payload/receipt 3.
Every failure fell between 201301 and 302204, while other work held the machine at 100 percent CPU.
An unchanged master rerun of the 46 at lower load passed 45. 201301, a five-phase mission,
ran out of the sweep's fixed 240-second budget at its last departure, there and in the baseline.

The failure logs had the same signature: the server resent RPCs that the client never acknowledged,
and in 19 of them it removed the player as inactive after 30 seconds. The next `?tp` then
went to a session the server no longer had. The world session ran its receive and keep-alive loops
as thread-pool tasks, and the sweep's wait conditions block pool threads on synchronous docker/mysql
checkpoint reads. The pool adds no threads while the CPU is above 95 percent, so the loops stopped.
`WorldSession` now runs both loops on dedicated threads, and HeadlessClient raises the pool minimum.

With that change the full sweep passed 468 of 469 under the same kind of load (other 1). The failure,
206304, missed the 10-second wait for `80 99` once and passed three isolated reruns and a parallel-8 rerun.
201301 passed in 235 seconds. Before you classify a failure, read its log: `Removed inactive Client`
or long runs of `Resending RPC` mean the harness stalled. Rerun the mission before you treat it as a server fault.
`MXO_QA_MISSION_SAMPLES=204304:5,208302:3,210201:1` stages three areas that stalled in the baseline.
NativeQa's bootstrap probe drives them through the same `WorldSession`.

After that change merged, master `6e343494` passed all 469 missions (2026-11-30, two sweeps run side by side at
`--parallel 4` each, master and the next-area refusal branch, both 469 of 469).

### Direct mission samples in one Native QA login

Set `MXO_QA_MISSION_SAMPLES` to comma-separated `mission:area` pairs and start
`mission-catalog-sample` with a fresh fixture directory. Areas are one-based. Clear
`MXO_QA_MISSION_PHASE` for a direct-sample session.

```powershell
$env:MXO_QA_MISSION_SAMPLES = '205204:2,205301:3,203305:4,308203:4,303105:1'
```

Wait for `state.json` to say `Ready`. Bootstrap starts each listed sample on the
disposable CSR_Tester, checks its staged checkpoint, required actors and props,
and aborts it normally before logging out. `mission-samples-bootstrap.json`
records each staged area, available entrance and mission-object approaches. A failed sample blocks readiness.
The catalog fixture disables ambient aggro. The aggro-enabled team fixture checks
its required helper at startup and refuses readiness if an ambient NPC attacks it.

In the native client, type `?missionphase 205204 2`. It accepts the exact mission ID
and starts the requested area without a contact. The chat confirmation discloses
skipped areas and staged carry-over. The command is enabled only for the live
disposable CSR_Tester in the catalog profile. Finish or abort the active mission
and leave combat before entering the next command. Use the same district and
start from the fixture's hardline if you want the same site selection as the
bootstrap probe.

Direct starts stage carry-over from authored goals. They leave the requested
area's goals open and do not award earlier receipts or rewards. A direct start
can pick a different site than a continuous run. Watch late arrivals after their
normal triggers. When no measured public entrance is recorded in Slums,
the console can print an assisted lobby approach for the selected car. That
approach skips the public door and must be recorded as assisted. Use the ordinary
elevator from that lobby.

After the actual phase starts, the console prints `READY Mission object` lines for its selected site.
Use that output when the bootstrap picked a different site. Each verified point gives world coordinates,
the yaw in hex and a copyable `?tp` command with the NAV sector, region and polygon. Board the ordinary
elevator before using an object approach. Record the teleport as assisted and still use the native radial
to search, loot or use the prop. For 205301 area 3, search and loot Furniture first, then use Computer.

### Pigeon escort exit

Use `MXO_QA_MISSION_SAMPLES=205204:2` with `mission-catalog-sample`, then type
`?missionphase 205204 2` after logging in at the fixture hardline. Follow the
printed street door and lobby car. The READY output also gives Pigeon's position
and the NAV-valid stand and facing at the upstairs car.

Talk to Pigeon, walk back to the upstairs car and wait for him to follow. Check
that goal 2 stays open upstairs. Use the floor car with Pigeon beside you and
verify that goal 2 ticks after the downride, area 3 opens and Pigeon is still
following. Bootstrap exercises the same Talk and elevator requests with
assisted player movement, then aborts the probe and returns to the starting
hardline.

### Earned checkpoint from earlier areas

Use `MXO_QA_MISSION_ID` and `MXO_QA_MISSION_PHASE` for one mission when the
actual earlier history matters. Clear `MXO_QA_MISSION_SAMPLES` first. Bootstrap
accepts the selected ID, plays earlier areas headlessly, and quits before the
selected floor. It uses the ordinary ticket path for ticket missions. Follow
the printed entrance after native login. `mission-phase-start.json` records the
earned scope. Clear both phase and sample options for a fresh contact-offer fixture.
