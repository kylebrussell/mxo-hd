# Machines critical chapter 1.1 diagnostic

## Camillo's optional Hack

The Computer at goal 1 of Scheduled for Deletion (201103) uses the shipped ComputerHack rule. The Operator identifies this optional action in the archived mission transcript. The Computer and MainFrame templates bind Hack to use 4, and the active computer templates bind it to use 5. The server checks the actual object's usable, its current spawn, and the actor's loaded Hacker level. The shipped server rule requires level 1 or above, succeeds at that point, and returns before the old Computer Hacking stat contest. Unmarked mission computer interactions and the tutorial keep their existing objective rules.

Successful Hack commits the goal and its XP together. The rule uses the weakling multiplier (67), XP multiplier (5), and XP knob (1) with the level basis 1 at level 1 and otherwise the actor's level minus one. That gives 6030 XP at level 19. These are the same constants corroborated in retail kill rewards, without the kill formula's NPC level difference. XP uses the server's existing mission-side notification. The rule's own `abilityMessageToCaster` calls are sent as the stock `81 67` ability line naming Hacker 52: `0x7a000140` "Hack failed! Make sure you have the %1z ability loaded." on refusal and `0x7a00013d` "Computer hacked successfully!" on success. They replace the earlier server-written English chat line. The XP reason is now recovered. The `80 e6` handler at `client.dll` `0x621e58f0` reads its reason as a u32 at +6 and picks the text through the jump table at `0x621e5b04`. Reason 30 is `0xdc000077` "from hacking a computer", which sits between lock picking (29) and disabling a security system (31), in the same order as the shipped `RST.LOCKPICK`, `HACKCOMPUTER` and `DISABLEDEVICE`.

The hack XP is therefore its own `80 e6 <xp> 1e 00 00 00` line, while kill XP keeps reason 1. `MissionPersistence.HackShare` credits kill XP first, so if the account cap trims a commit, the cut falls on the hack part.

Two parts are still not recoverable:

- **The progress bar.** The Computer's HackUsable stores a 10 s base activation (2 s minimum, 20 s maximum) scaled by Computer Hacking 643 × 0.75. The stock client sends the use immediately, so the bar must be server-started, and both its starting record and its duration formula are server-only. The `Hack_Progress` widgets belong to the hacking-construct view, not to computer hacks.
- **Camillo's movement.** This is mission scripting rather than Hacker-ability behaviour: no shipped script moves him, and the audit tracks it here instead of on ability 52.

The short `mission-computer-hacker` fixture loads the full Hacker prerequisite profile in 8 memory plus Self Defense. Start with `?missionphase 201103 1`. Open the printed street door, enter the lobby, then choose Open on the stock lift. Wait for the Operator’s “Sending you to the right floor” and for arrival on the mission floor. The Computer is introduced after that ride. Use the printed NAV stand and facing, including the assisted `?tp` if needed, only after the ride finishes. Unload 52 with `?qaunload 52` and use the stock Hack action. Expect a Load Hacker notice, goal 1 still open, the computer still offering Hack, and no XP. Use `?qaload 52` and verify the +8 Computer Hacking modifier. Hack again for one goal completion, one 6030 XP gain at level 19, and an idle terminal. Talk and defeat can still complete the mission if the optional Hack is skipped. Record any stock progress bar and feedback. [Native route and results](https://github.com/kylebrussell/mxo-hd/pull/951#issuecomment-7096242749)

[Archived operator line](../research/missions/transcripts/Mach1-1-3.md#L18), [shipped object uses](../data/object_usables.csv#L2), [client mission-key rule](../research/client-scripts/clientrules.py#L169), [server loaded-ability rule](../research/client-scripts/serverrules.py#L503), [experience constants](../research/client-scripts/README.md#L142).

This package prepares normal-wire validation of the three existing Agent Gray missions:201101 Interference,201102 Redpill Redux,201103 Scheduled for Deletion. Five phases and14 goals. No mission XML, production runtime, objective policy, reward formula or placement is changed.

## Existing authored boundaries

The XML comments cite research/missions/screenshots-pilot-Mach1-1-1.md and research/missions/transcripts/Mach1-1-2.md / Mach1-1-3.md. Archived retail replays provide the titles, dialogue, NPC names and observed events. Sites, summaries, objective text, appearances, enemy counts and unobserved scripting remain existing authored approximations.

Interference carries Mrkos to Bulgey through two sites; Protect is authored, and its unobserved reward inherits Redpill Redux's88000XP/59500info. Redpill Redux uses Access_Card6791 as Agent Long's key; talking to Dalton waits for it instead of a source-unproven locked-room mechanic. Scheduled for Deletion omits the unrepresented security camera and makes computer Use optional with no claimed effect on Camillo's network; Camillo waits in place and hostile Talk is a proximity objective. Its reward also inherits the neighboring observed mission. Missing unexplained inventory rewards remain omitted. This package does not promote these substitutions to retail completeness.

## Fixture and shared dependency

Discovered NativeQa mode:machines-critical-opening. Read-only command:NativeQa --fixture-plan machines-critical-opening. Only Claude operates native setup/client and merges.

The level50/org2 CSR110 starts at the existing Mara area17000/495/2300 with2/17/1006/77 and level-appropriate XP. Earlier receipts1201,1204,1203,1205-1208,2201-2210 are seeded. All three selected IDs remain uncompleted. Existing strict dev/throwaway layout seed201101 selects sites only; no GM or callback/combat RNG override. Existing weaken assistance still requires normal combat actions and never directly closes goals.

Temporary shared test-helper dependency:PR190 commit a03be45f235f421a29fa958dafd72ddcc135699e plus the response-window change from6c8339e202a5a4ee1c93af454359cf386ecb12b2. This branch imports those exact changes, with no alternative selector. The current8096 response window supplies Critical plot/title/index, not an assumed index0; accepted persistence supplies the actual definitionID. When190 lands, identical helper changes deduplicate. The PR base stays master.

## Claude one-pass checklist

Open Contacts > Agent Gray > Call. Confirm Critical Interference, read details and accept. Meet Mrkos, lead her outside, defeat actual attackers and bring her alive to Bulgey; Protect must close through actual survival/completion. Verify completion summary/rewards and next Critical Redpill Redux. Loot Agent Long's owned key through his real corpse, defeat the named attackers, talk to Dalton only after the prerequisite, and escort him to the extraction contact. Complete Scheduled for Deletion using the real optional computer action, hostile proximity Talk and normal defeat. Check all three completion summaries, reward deltas and next story offer.

Observe actual models, door access and walkable approaches; missing or inaccessible objects are failures. The shared headless driver uses existing movement shortcuts which can cross walls. A future protocol PASS will not establish native geometry/model/accessibility or original retail scripting. Native189 found a computer inside a wall; this package's fresh run is HELD for the separately owned placement investigation. No source record or saved placement is changed here.

## Validation

Full unit suite: 4543 passed (72 seconds). Focused Machines contracts: 8 passed. Both configurations built and actual read-only plans/provenance passed; all-module AbilityAudit and Python12 passed, with three ignored CRLF artifact roundtrips exact. Draft NOT READY. Fresh is HELD for placement review and native checks are pending; no end-to-end PASS claimed.


## PR195 integration (headless review pending)

Locally merged exact PR195 ff40c35c; production runtime and data match that parent byte for byte. This draft DEPENDS ON195 and is not native READY until its parent merges. The previous blanket headless placement hold is replaced by explicit root launch review; the granted driver has now passed as recorded below. Native194 proved the default source computer pose physically visible/usable; this is not blanket accessibility proof for every authored mission site.

All three organization drivers share the identical optional evidenceLabel finalizer. It writes database-unique raw staging, all RPC/03 lists, actual DLL path/config/hash, current saved payload as exact HEX and selected completion receipts before context disposal. Proof capture failure cannot silently turn a successful case into PASS or replace an existing scenario failure.

Current scoped contracts: 29 passed. Previous full-suite evidence remains valid for its documented source; no full repeat for pure upstream integration and fixture-only proof capture. Both actual configurations/plans/provenance are refreshed before root review. The headless result is recorded below; native verification remains pending.


## Granted headless result on exact PR195 runtime

machines-critical-opening PASS in 48.7 seconds, runner exit0, standard server disposal complete. Actual wire proof contains 3 completed-mission80a2 messages, 5 staged phases and 14 actual80a0 goal-done records (including automatic prerequisites/protection where applicable). Every selected completion receipt is exactly1; final active payload isNULL; protocol problems0. Selected receipts were earned by the normal protocol, never SQL-granted.

Actual source: C:\Users\russe\Developer\mxo-wt\codex-machines-critical-opening\hds\bin\Debug\net8.0\hds.dll (Debug), SHA256 44DA2E5DD7354CEB1DC86AC297DA87AC85A4E48E4741EC8B239F918E8D514420. Evidence saved in finally before teardown: C:\Users\russe\AppData\Local\Temp\mxo-machines-critical-mxotest_run_1_d8c16e9f02.json, SHA256 b8c0f715d08fa981792bb2df2caedf7c48f2697486f307e025d12153148c0f5d; its sibling-debug.log retains raw staging. All RPC/03 lists, current payloadHEX and selected receipts are included (283 RPC records, 89 view lists). Permanent stdout/exit and combined accounting:Temp/mxo-m4-chapters-195. All three runs together earned11missions/22phases/61goal-done records with globalpeak2servers; this case usedparallel1.

This is headless protocol/receipt evidence, not native rendering, walking, reachability or full-retail proof. DRAFT DEP3 ON195; native READY remains subject to parent merge and Claude's real-client review. No runtime/source changes or builds occurred while any driver was active.
