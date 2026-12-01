# Native ability QA fixture

NativeQa prepares a disposable server and test database. Observe the real client to verify native behavior. Helper-generated requests provide headless coverage.

Build `hds` and this project in Release first. Run from this checkout:

```powershell
dotnet tools/NativeQa/bin/Release/net8.0/NativeQa.dll <checkout> <new-output-directory> <build-label> [npc|outdoor]
```

It creates `C:/Users/russe/Developer/mxo-client.lock` atomically with CreateNew and exclusively holds it, respecting both other agents' text reservations and open handles. An existing reservation stops startup before database or server work; coordinate through the handoff rather than deleting it. It records acquisition/release in the shared handoff, snapshots the server binaries, and uses native ports 11000/10000. The account `CSR_AbilityQA` accepts a placeholder password and exposes only a disposable copy of CSR_Tester (110), with level-50 abilities. The optional `npc` argument starts beside the test NPC cluster; otherwise it starts at Mara. No other main-database character is read or modified.

Wait for `state.json`, launch the existing client with `-nopatch -noeula`, and enter as CSR_Tester. Create an empty `helpers` file in the output directory to connect QAFriend, QAFar, QAOther and QAEnemy. The enemy is durable enough for control/gunfire checks; it must issue `?pvpflag on` after entering the world.

Place individually named JSON files under `requests/`. Each produces a corresponding `responses/` file. For example:

```json
{"actor":"QAEnemy","action":"cast","ability":315,"target":"CSR_Tester"}
```

Supported helper actions: `chat` (`text`), `cast` (`ability`, `target`), `ranged` or `melee` (`target`), `stop`, `move` (`x`, `y`, `z`), `invite` (`target`), and `accept` (`inviter`). Optional `delayMs` delays that request by up to 30 seconds. Requests act only through the named headless helpers. `events.jsonl` records selected server diagnostics including combat-view rounds; timestamps are batch-read times, not precise effect timestamps. `server.log` retains full output. The `outdoor` start at `(26000,495,-1498)` provides clear space to watch helper-versus-helper combat as a native bystander.

Close the real client and create an empty `stop` file for orderly shutdown. The finally block resets main CSR_Tester to Mara `(23828,495,13984)`, full health/IS, PvP off and mission 986 only, verifies the result in `stopped.json`, appends the handoff and releases the lock. Verify `stopped.json` and the absent lock before another native session. An unhandled process termination requires manually running the same reset through the test harness; do not assume cleanup ran.

## Listener scope

NativeQa uses IPv4 loopback for auth TCP 11000, margin TCP 10000 and
world UDP 10000. The primary address is `127.0.0.1`. Bootstrap checks
use the same address with allocated ports. Both paths check the actual
listener table before reporting readiness and print the three endpoints.
Only the separate account-signup fixture opens the loopback HTTP API.

The overnight Windows Firewall notification events on November 28 pointed
to the .NET test runner's `testhost.exe`. The console and UDP transport
tests now bind their test sockets explicitly to loopback as well. This
requires no firewall rule or other host setting.

## Parallel Windows fixture

Run the second fixture with a fresh output directory and a separate IPv4 loopback address. The stock client keeps auth TCP 11000, margin TCP 10000 and world UDP 10000. A fixture on `127.0.0.2` can use those same ports while the primary fixture serves on `127.0.0.1`.

```powershell
$repo = (Get-Location).Path
$run = Join-Path $env:TEMP "mxo-native-secondary-$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
dotnet tools/NativeQa/bin/Release/net8.0/NativeQa.dll "$repo" "$run" <build-label> <mode> --bind-address 127.0.0.2
```

After `state.json` reports Ready, run the client launcher in another shell. It verifies the fixture PID's listeners at the published address and ports. It reuses the dedicated client at `$env:USERPROFILE/Developer/mxo-client2/MxO` and updates that copy's `autoexec.cfg` for the run. Set `-SecondaryClientDir` to use another existing plain copy. The launcher reserves the copy while its client is running. `-PrepareOnly` updates the configuration without starting a client. The launcher requires both `127-0-0-2.nip.io` and `Recursion.127-0-0-2.nip.io` to resolve solely to the fixture's loopback address.

```powershell
./tools/RealClient/Start-NativeQaClient.ps1 -FixtureDirectory "$run"
# Log in using the account from state.json and a placeholder password.
./tools/RealClient/Start-NativeQaClient.ps1 -FixtureDirectory "$run" -Stop
New-Item -ItemType File -Path (Join-Path $run 'stop')
```

The secondary fixture uses the `Codex_SecondQA` account and its own CSR_Tester110 row, database, snapshot, logs and lock. Its shutdown drops only its disposable schema. The client launcher uses a windowed 800×600 config and records the owned matrix PID. Send posted input only to that PID's window. The existing `Invoke-RealClient.ps1` game click, double-click, right-click and drag switches move the real cursor. The secondary launcher records Defender's baseline and checks it after stopping the owned client.

## Read-only fixture environment check

`dotnet tools/NativeQa/bin/Release/net8.0/NativeQa.dll --fixture-plan ignored-actions` prints the actual environment used by the server launch and exits before paths, locks or database setup. The ignored-actions mode must report `MXO_DEV_COMMANDS=1` and `MXO_GM_CHARACTER_IDS=110`. Explicit QA modes `remaining`, `ignored-actions`, `coder-pets`, `styles`, `data-mining`, `death-presentation`, `actions` and `health-callbacks` enable dev commands; default and unknown modes disable them. Only ignored-actions grants GM to copied110. This repairs a fixture configuration regression and does not change any reported native observations. Configuration comes from one shared plan; CLI regression tests inspect that plan without running a fixture.

## EMCP Blast partial fixture

Claude-only mode `emp-blast` owns2,17,1025 and starts at the NPC fixture with exact dev commands enabled. Read-only preflight: `dotnet tools/NativeQa/bin/Release/net8.0/NativeQa.dll --fixture-plan emp-blast`. `?combatdepth empweakness on 6000` sets only the selected NPC marker and explicit fixture HP in a disposable `mxotest_` database; `off` removes it. This does not establish production marker owners. See [EMP evidence](../../docs/ABILITY-EMP-BLAST.md) and the pinned PR checklist.

Mode configuration and safe pending-branch ports are documented in [Modes/README.md](Modes/README.md). Read-only `--fixture-plan` now also reports the exact immutable loadout, spawn and ordered SQL stages without executing them.

For a pre-placed hotbar, supply the active ability and style IDs in order via `NativeQaModePlan(hotbarAbilities: ...)`. `--fixture-plan` and the READY output print the slot map on stock page 2. The launcher uses the retained disposable `cui.cfg` copy in Temp's `mxo-qa` folder (`%TEMP%\mxo-qa\cui-template-CSR_AbilityQA-CSR_Tester_6E.cfg`) or the file named by `MXO_NATIVE_QA_CUI_TEMPLATE`. It sends the patched copy to the disposable CSR account in the login response.

The 7.6005 client keeps each character's UI under **`%APPDATA%\The Matrix Online\Profiles\<account>\<handle>_<charId hex>\cui.cfg`**, next to `ctclr.cfg`, `pblip.cfg` and `signpost.cfg`. It is not under the install folder, which has no `Profiles`. The account is `CSR_AbilityQA`, or `Codex_SecondQA` for the secondary endpoint, and the character folder is `CSR_Tester_6E`.

If the Temp template is missing and `MXO_NATIVE_QA_CUI_TEMPLATE` is unset, the launcher takes that profile file automatically. It validates the file, installs a disposable copy at the Temp path, and seeds from it. Only when the profile does not exist either, because CSR_Tester has never logged in on this machine, do hotbar modes start without Margin character UI (type `0c`) and print manual hotbar steps.

To install or refresh the template by hand, run:

```powershell
dotnet tools/NativeQa/bin/Release/net8.0/NativeQa.dll --capture-cui-template "$env:USERPROFILE\Developer\mxo-client\MxO"
```

A client folder without `Profiles` resolves to the `%APPDATA%` profile. You can also pass a direct path to any valid stock `cui.cfg`, plus an optional second argument for a custom output path. `--capture-cui-template` validates the version 2 / shortcuts version 1 binary layout before installing the template.

## Inventory hit-test A/B (PR640)

Use one stock client, one fixture at a time, and keep the client build, window size, and click method fixed. Use separate fixture output directories. Close the stock client completely between arms. The server seeds the same bag, skills, and stands in both modes.

1. **A, seeded control:** run `ability-parity-starter-decompile-skill`. Open Inventory with **I**. Record the game window dimensions, the title-bar and slot-5 coordinates, whether the pill tooltip appears, and where one drag or click lands. The page 2 slot 1 Decompile ability identifies the known misrouted clicks.
2. **B, stock defaults:** with the client closed, find the active client's disposable `Profiles/CSR_AbilityQA/CSR_Tester_6E/cui.cfg`. If present, move that one file to a unique backup name ending in `.pr640-A.bak` in the same directory. If absent, start with it absent. Run `ability-parity-starter-decompile-clean-ui`. It omits Margin character UI data (type `0c`), so the client can start its default UI state. Keep the other settings and profile files from A. Do not supply a blank or hand-edited file.
3. Repeat the title-bar drag and pill hover before mapping any shortcuts. Open the Item Decompiler's context menu in bag slot 3, use **Activate Item**, and click the Health Pill in bag slot 5. Record whether `81 31` and `[DECOMPILE] ... item=2399` appear. If bag hits register, run the slot 6, unload/reload, and Compiler/Analyser steps printed at READY.
4. After the client exits, save any newly written stock `cui.cfg` as the B artifact and put the A file back if one was moved. Use unique names for both artifacts. Compare the hit behavior and requests even if neither arm activates the item.

This compares the character UI provided at login. A persistent miss in B leaves window coordinate mapping and any layout state outside `cui.cfg` open.

### Inventory and right-panel input

PR640 traced the missing Inventory and Mission clicks to a transparent desktop-app window covering the right edge of the game window. Move the game window clear of that overlap before testing bag or right-panel clicks. Confirm a bag tooltip before committing an item action. If the drawing and hit regions differ, measure the actual tooltip location for the active window. The observed 300% DPI session also required accounting for the outer-to-client origin. [PR640 native diagnosis](https://github.com/kylebrussell/mxo-hd/pull/640#issuecomment-7067089813)

The title and pill clicks differ by 299 vertical pixels and activate the same slot. A fixed coordinate scale would preserve the vertical separation, so check for a shared clamped/stale cursor or a different hit region receiving both clicks. The click helper takes physical pixels relative to the outer game window. A desktop screenshot uses desktop pixel coordinates. Subtract the outer window's left/top when measuring from the entire desktop, and record the actual client size separately.

With the existing client PID and Inventory open, run:

```powershell
./tools/RealClient/Invoke-RealClient.ps1 -ClientPid <pid> -InspectPointer 882,245
./tools/RealClient/Invoke-RealClient.ps1 -ClientPid <pid> -InspectPointer 869,544
```

Use fresh measured points from that window if it moved. Samples include DPI, outer origin, effective Win32 client size, the child-relative message coordinates, the round-trip screen point, the actual cursor and its clip rect. Inspect once with the pointer physically over each intended point. The diagnostic never moves the pointer or sends input. If both round-trips reach their intended distinct points on the same game window with the cursor correctly placed, capture a real hover on each bag corner and a working Upgrade button at similar coordinates. The remaining discrepancy is after the Win32 mapping, inside the client's focus, capture, or hit-testing path.
