# Stage 7: the session lifecycle

(Work in progress; sections are filled in as each part lands.)

## The flaky indoor leg (fixed)

**Symptom:** in `?e2e=relog` / `?e2e=fight` the indoor walk sometimes reported `legsBlocked: 1`, blockedAt
`[18619, 495, 3947 → 18629, 3930]`, about 20 units short of the waypoint, with combat on or off.

**Reproduced offline:** `tools/probe-flaky-leg.ts` walks the e2e's route the way `walkTo` does (steps of speed × dt,
dt varied like timers) with every door open. From 17620, 495, 3093 (where the e2e starts its indoor check),
**48 of 48 runs** stopped at 18619.1, 495, 3947.5. No door stands within 600 units, so neither the door gate nor a
door state race was involved, and no mob was in a doorway.

**Cause:** `exitEdge` in `src/world/nav.ts`. Outdoor polygon 3 of Slums sector 915, region 5, has a south-east side made
of two nearly collinear edges: a wall piece (18387,3813 → 18527,3894, slope 0.5777) and a link piece to polygon 4
(18527,3894 → 18711,4000, slope 0.5771). The route's waypoint pair crosses the middle of the link piece. The wall
piece's line, extended past its end, is crossed a hair earlier than the link piece's, by far more than the 1e-6 tie
tolerance, so the wall won. The walker was refused at the edge and slid along it. Whether a live run hit this
depended on the exact start: where navSamples and the outdoor walk left us, and so the route's waypoints.

**Fix:** a crossing only counts for an edge whose segment holds the crossing point. An edge's line crossed outside its
segment is ignored, except when the walker already starts past that line (t ≤ 0), where it stays as the fallback.
After the fix:

| Check | Result |
|---|---|
| `probe-flaky-leg.ts`, entry and climb routes, 48 runs each from 17620,495,3093 / 17020,495,2693 / 17320,495,2693 | 0 legs short in 144 runs, top floor reached in every one |
| Unit test (`tests/nav.test.ts`, the two real polygons) | the link piece is crossed; walking into the wall piece is still refused |
| Live `?e2e=relog` (fresh DB, `MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`) | pass: indoor 0 legs blocked, 0 retries, gate 20 blocks / 6 passes, 10/10 `?sector` checks, relayed 33/33, relog distance 0 |
| Live `?e2e=fight` (fresh DB, same settings) | pass: indoor 0 legs blocked, 0 retries, fight pass |

**More robust e2e:**
- `walkTo`'s stuck counter now counts steps in a row. It used to count over the whole leg, so a long leg with a few
  slow frames could end early.
- When a leg stops short with no door near, the indoor check tries it once more and reports it under `retriedLegs`. A
  second miss still fails the check.
