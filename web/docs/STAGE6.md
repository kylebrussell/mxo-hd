# Stage 6: combat groundwork (interlock data, combat protocol, FX and audio, combat controller)

**Status (2026-11-24):** all five parts done.
- **Interlock data:** every `.ilb` and both masters decode completely.
- **Combat protocol:** decoders and encoders written, and checked against two live fights on a disposable server.
  Every combat RPC the server sent decoded exactly, and every view-list byte was accounted for.
- **Controller:** tested against fake interfaces, then replayed over the live fights with the install's data. All 177
  clips it played resolve on the fighters' real Stage 3 models and bind.
- **FX and audio:** decoded and documented.
- Gaps and server proposals are at the end.

| Part | Code | Tests | Evidence (notes folder `stage6-evidence/`) |
|---|---|---|---|
| 1 Interlock databases | `src/formats/ilb.ts`, `tools/probe-ilb.ts` | `tests/ilb.test.ts` (14) | `probe-ilb.txt` |
| 2 Combat protocol | `src/net/combat.ts`; a parts hook in `src/net/views.ts` | `tests/combat-net.test.ts` (11) | — |
| 3 Live capture | `tools/combat-capture.ts`, `tools/decode-combat.ts`, `tools/replay-combat.ts` | — | `fight1*.txt/jsonl`, `fight2*`, `entries-moves.txt` |
| 4 FX and audio | `src/formats/fxb.ts`, `src/formats/sound.ts`, `tools/probe-fx.ts` | `tests/fxb.test.ts` (8), `tests/sound.test.ts` (6) | `probe-fx.txt` |
| 5 Combat controller | `src/combat/*` | `tests/combat-controller.test.ts` (7) | `fight1-replay.txt`, `fight2-replay.txt` |

`npm test` runs 137 tests (11 files) and passes, as do `npx tsc --noEmit` and `npm run build`.

Stage 6 is combat: abilities, interlock choreography, effects and audio. It depends on Stage 3 (characters and animation
playback) and Stage 4 (entity and view parsing), which other branches are building. This stage does the parts that
don't need their code:

1. decoders for the client data (`src/formats/ilb.ts`, `fxb.ts`, `sound.ts`);
2. decoders and encoders for the combat traffic (`src/net/combat.ts`), checked against a live fight;
3. a combat controller (`src/combat/*`) that drives abilities through animation, FX, audio and HUD interfaces.

Evidence notation: **V** (verified) means read directly in the client's code or string tables, or true of 100% of the
shipped data. **I** (inferred) follows from how the data is used, without tracing the code that uses it. **U** means
unknown. The client.dll addresses are for 7.6005, image base 0x62000000. Probe outputs are in the notes folder
`stage6-evidence/` (`probe-ilb.txt`, `probe-fx.txt`). They are statistics only, with no game data.

## 1. Interlock databases (ILDB: `.ilb`, `.ilmb`, `.ildb`)

**Result:** fully decoded. Every chunk, field and rule program parses with nothing left over, across all 1,524 `.ilb`
files and both masters (`npx vite-node tools/probe-ilb.ts`):

| Set | Files | Parsed | Groups | Moves |
|---|---|---|---|---|
| newcombat-db `.ilb` | 1,451 | 1,451 | 5,230 | 25,732 |
| movement-db `.ilb` | 73 | 73 | 73 | 353 |
| combat master `.ilmb` (0x24000b8b) | 1 | 1 | 5,229 | 25,695 |
| movement master `.ilmb` (0x3a0002f7) | 1 | 1 | 73 | 353 |

### Container

The header is the standard 32-byte Monolith chunk header.

| Offset | Field | Confidence |
|---|---|---|
| 0x00 | `'ILDB'` | V |
| 0x04 | u32: file size − 32 | V (1,526/1,526) |
| 0x08 | u32: count of root `GRP ` chunks | V (1,526/1,526) |
| 0x0C | u32: 0x01000012 | V (constant) |
| 0x10 | u32: 0xdabeef02 | V |

Each chunk is `tag, u32 size, u32 word`. When bit 31 of `word` is set, the chunk is a leaf and the low 24 bits repeat
the size. Otherwise `word` is the child count. Every file has the same tree shape:

```
GRP { NAME(u16 len + latin1)  DATA{ MOVE{ DATA GRID RULS AGGR{events} DEFE{events} } … } }
```

Census over all files:

| Path | Count | Path | Count |
|---|---|---|---|
| GRP, NAME, DATA | 10,605 each | AGGR/ANIM | 162,511 |
| MOVE, and each of its DATA/GRID/RULS/AGGR/DEFE | 52,133 each | DEFE/ANIM | 187,205 |
| AGGR/CAME | 2,337 | DEFE/CAME | 4,184 |
| AGGR/DLTM | 8,388 | DEFE/DLTM | 1,834 |
| AGGR/HYPD | 28 | DEFE/HYPD | 4 |
| AGGR/NOOP, BLEN, REAN | 2, 1, 1 | other tags | none |

### MOVE (loader 6264e7e0)

| Chunk | Layout | Confidence |
|---|---|---|
| DATA | u16 length, name, u32 flags (move +0x18), u16 duration in ms (divided by 1000 into +0x0C). No trailing bytes in any file. | V |
| GRID | 24 bytes: three 64-bit bitsets (+0x1C/+0x24/+0x2C). Set 0 is non-zero on 50,134 moves, set 1 on 10 (the Wall Kick moves), set 2 never. | Layout V. I: an 8×8 grid of space the move needs free (set 0) or needs a wall in (set 1). The bit-to-cell mapping is U. |
| RULS | rule program (below) | V |
| AGGR / DEFE | event tracks for the aggressor (fighter 0) and the defender (fighter 1) | V |

Durations run from 200 to 26,447 ms. No event is timed past its move's duration, and event times never go backwards.

Group names are `:`-separated paths, such as `KS vs KD:Hit:HH`. The trailing two letters are the result, aggressor
first: H = hit, M = miss (I, but every name agrees with the flag bits).

**Flag bits.** Bits 0–12 are named by the client's own string table (V, 62651d40):

| Bit | Name | Bit | Name |
|---|---|---|---|
| 0x1 | AHITS_DMISSES | 0x80 | HYPERDODGE |
| 0x2 | AMISSES_DHITS | 0x100 | SPECIAL_MOVE |
| 0x4 | AMISSES_DMISSES | 0x200 | WITHDRAW |
| 0x8 | AHITS_DHITS | 0x400 | KILLING_MOVE |
| 0x10 | SHORT_MOVE | 0x800 | OPPORTUNITY_ATTACK |
| 0x20 | DRAW | 0x1000 | FINISHING_MOVE_BOTH |
| 0x40 | FINISHING_MOVE | | |

Three higher bits have no client name, so these names are ours:
- **0x1000000 `TRANSITION` (I):** set on all 5,920 moves in the Transitions-from, Stand Transitions, Prone, Prone
  iLb/VLb Recovery and Withdraw groups. For example, `Trans Stand-SS` has flags 0x1000000.
- **0x8000000 `BULLET_TIME` and 0x10000000 `BULLET_TIME_HYPERDODGE` (I):** the client indexes moves whose flags equal
  exactly these values in a second table (62649ac3). They occur only in the `BulletTime` group.

No other bits are set anywhere.

### Track events

Every event starts with a u16 time in ms. The tag picks the command class (the class names are the client's strings).

| Tag | Client type and class | Body after the time | Confidence |
|---|---|---|---|
| ANIM | 10, Animation Command | u32 animation ID | V |
| REAN | 22, Referential Anim Command | u32 animation ID | V |
| BLEN | 22 (the factory maps BLEN to the same class as REAN) | u32 animation ID, then an f32 (2.4) that the loader never reads | V |
| CAME | 19, Camera Command | f32 param (always 1.0); f32 transition seconds; f32[3] look-at point; three f32[3] path points; two u8-length word lists | Layout V; meanings I |
| DLTM | 23, Dilate Time Command | f32 duration (s), f32 param (usually 0.01), f32 time scale | Layout V; meanings I |
| HYPD | 25, Start/Stop Command | u8: 1 start, 0 stop (16 of each) | V |
| NOOP | 12, Timed Command | nothing | V |
| VELO / ROTV / MOVE | 13 / 15 / 17, Timed Vector Command | f32 ×4 | V; not used in the data |

- **Camera fields.** The transition time is 0 for every "instantly" camera and above 0 for every "alongbezier" one
  (0–18 s). The look-at point is non-zero only when the anchor is "point". The three path points are read as the
  camera's bezier path.
- **Camera word lists** (V, 627b5c60 and 627b5d30):
  - First list (anchor): aggressor 1, defender 2, point 4, combatcenter 8; `_head` adds 0x10, lock adds 0x20.
  - Second list (motion): toposition 0x100, alongbezier 0x200, instantly 0x400, todefender 0x800, toaggressor 0x1000.
  - In the data: anchors point 3,488, combatcenter 2,564, combatcenter_head 278 and others; motions instantly 4,689,
    alongbezier 1,832.
- **DLTM.** The consumer at 625f6fe3 skips the event unless the third float is above 0, and passes the third and first
  floats to 6216a490. Its defaults are (1.0, 0), which is why the third float reads as a time scale and the first as a
  duration. Common values are 0.04–0.18 s at scale 0.1; there are 33 distinct triples. The console variable
  `ILFocusTimeMode` (default 3) changes how it is applied.

The client would drop an unknown tag. The parser keeps it raw instead; the shipped data has none.

### Rules (RULS)

A program is a u16 count followed by that many rules. Each rule is a u8 type and a body, built from a prototype the
client registers at startup (62656ce0, 62656330). The class names are the client's allocator strings.

**Subject byte:** 1 aggressor, 2 defender (V: a "KS vs KD" sheet tags subject 1 Karate + speed and subject 2 Karate +
defense), 3 both, 4 actor (movement sheets).

| Type | Class | Body | Rules |
|---|---|---|---|
| 1 | TacticalSettingRule | u8 subject, u8 from, u8 to. The index into speed/power/defense/block/stand/required; 6 or more means none (V). "D" in names means "defense", the Grab tactic. In transitions, from→to is the tactic before and after. | 103,722 |
| 2 | DistanceRule | u8 range (0 short, 1 medium, 2 long; anything else short), u8 mask (1 static, 2 moving, 4 fallback). The client forces subject 3 (V). | 70,607 |
| 3–12 | MoveRule | u8 subject, u16-length value string, u16-length qualifier string (V) | see below |
| 13 | ActionSelectionRule | same body as MoveRule | 688 |
| 14 | ActionChanceRule | same body | 434 |
| 15 | ActionDelayRule | same body | 390 |
| 16 | ActionGenderRule | same body | 0 |

MoveRule kinds (all I, from how values pair with group and move names):

| Type | Kind | Values | Rules |
|---|---|---|---|
| 3 | direction | "0"–"7": 8 sectors, matching move names "Dir N" and "Dodge from N" | 16,281 |
| 5 | posture | faceup, facedown, ilb, vlb, blind, visual… with begin / end / recover | 14,433 |
| 6 | ability | a style or GOB ability symbol; the qualifier is required, fallback, succeeded, failed, or a second style for style transitions | 58,753 |
| 8 | weapon | ranged_single_pistol, ranged_rifle, …; value→qualifier for draw transitions | 53,766 |
| 9 | numeric | "15" with "defender" on opportunity attacks; meaning U | 1,555 |
| 10 | weaponLost | Pistol Disarming Shot only | 4 |
| 12 | event | withdraw, move-type=finishing-move, `<ability>=succeeded` | 892 |

Types 4, 7 and 11 are registered but never used.

- **Coverage: 52,133 of 52,133 programs (321,525 rules) decode fully, with no bytes left over.**
- **How rules combine (I):** several rules of the same kind and subject are alternatives (OR); for example, a virus
  move lists dozens of abilities. Rules of different kinds must all hold (AND).
- **The client never evaluates MoveRules:** their match methods just return true. Picking a move from the rules was
  the server's job. mxo-hd now does it for tactic exchanges (`data/combat_animations.json`), and the browser only has
  to play the move the server names. The controller's `chooseExchange` (section 5) is a local fallback for previews
  and tests.

### Animations, FX and sound

ANIM, REAN and BLEN carry an ID from `resource/Characters/animations.tbl` (rid 0x2400002d), which `ilb.ts` also
parses.

- **Layout of animations.tbl:**
  - header: u16 4, u16 0x1a1a, then u32 5,442 name entries, each `{u8 len, name, u16 id}`;
  - then u32 tag and u16 = number of sets + 1 (I);
  - then 18 sets, each `{u8 len, path prefix, u32 tag, u16 count, count × (u16 animation ID, u32 .ana rid)}`.
  - The `shared` set has 5,368 entries; the others override IDs per body type or NPC. The set tags aren't rezmap rids (U).
- **Resolution:**
  - 349,718 references to 2,940 distinct IDs.
  - 2,939 of those IDs have a name, and 2,936 of them resolve both by name to a `.ana` in rezmap.lta and through the
    shared set. 2,932 shared-set rids exist in rezmap.ltb.
  - Unresolved: ID 0 (2,437 references: empty slots in exchange moves), two names with stray spaces, and
    `SP_A_SRFM_SPLbStomp`, which has no `.ana`.
  - Example: move 748 plays `A_A_SRSM_ALb_KickRevBlowout` for the aggressor and `V_D_SRSM_KickRevBlowout_F140` for the
    defender.
- **The ILDB has no FX or sound references at all.** Those are keyframe events inside the `.ana` files (section 4);
  the client's 62659db0 looks up an `ability_invoke` key in the ANIM's animation to time the hit.

### Master vs per-file `.ilb`

- **The `.ildb` manifest** (V) is `u32 0x01000001, u32 count, count × {u32 rid, u8 len, backslash path to the .ilt
  source sheet}`, sorted by name. `interlock_master.ildb` (0x58000070) lists 1,450 newcombat sheets; 0x3a0000dd lists
  the 73 movement sheets.
- **The master `.ilmb` is the manifest's sheets' groups concatenated in manifest order.**
  - Combat master (0x24000b8b): 5,229 groups and 25,695 moves, the concatenation exactly. 5,219 groups are
    byte-identical; the other 10 have the same names and moves, but 19 durations are 1 ms shorter in the master, and
    4 moves differ in their DLTM values or have a BLEN in the sheet that is a REAN in the master.
  - `Sizzles.ilb` is in neither the manifest nor the master.
  - Movement master (0x3a0002f7): 73 groups and 353 moves; 22 groups are byte-identical; in the other 51, 128 moves
    are 1 ms shorter in the master and 1 differs otherwise.
- **The client loads the master:** the console variable `ILCombatDatabaseMasterID` defaults to 0x24000b8b (625f63ea),
  and autoexec.cfg points the list variables at the manifests. So the browser needs exactly one 9 MB resource for all
  combat choreography.

### Move IDs and the 64-bit round-entry references

- IDs are 255 + the move's file-order index, counted separately per database rid. The loader resets the counter to
  255 (from 629ccb84) when it loads a database by rid (62649f70); 62649a4a writes the ID at move +0x38 and the rid at
  +0x3c.
- **A reference is `(rid << 32) | moveId`, sent as a little-endian u32 ID then a u32 rid.** That's the same packing as
  mxo-hd's `CombatRoundEntry.Reference`, which reproduces captured entries byte for byte.
- In the combat master, IDs run 255–25,949: 748 is `AikidoAbility KickRevBlowout` (2,500 ms, flags 0x100), 21012 is
  `Trans Stand-SS`. **All 7,435 rows of mxo-hd's `data/combat_animations.json` match on ID, name, group, flags and
  duration.**
- The movement master has no master variable. Its sheets probably load from the list, each with its own counter (I).

### API (`src/formats/ilb.ts`)

- `parseIldb` returns typed groups and moves: flags as named booleans, rules as an AST (`ruleToString`, `rulesOf`), and
  raw bytes kept for groups, moves, rules and unknown events.
- IDs: `assignMoveIds`, `findMove`, `moveRef` / `splitMoveRef`, and `InterlockLibrary`, which resolves an (ID, rid)
  pair across databases.
- Combat helpers: `exchangeGroups` / `exchangeMoves("SS vs SP", short?)`, `standTransitions(style, 'To' | 'From')`,
  `moveAnimations`.
- Side formats: `parseIldbManifest`, `parseAnimationTable`.
- Tests: `tests/ilb.test.ts`, 14 tests on synthetic bytes.

### Open questions

- The meaning of the GRID bits.
- The camera's +0x14 parameter (always 1.0) and DLTM's middle float.
- The number in rule type 9, and exactly how rules combine (the client never evaluates them).
- The posture words `ilb`, `vlb` and `blind`.
- The animations.tbl set tags.
- Whether movement-db moves are referenced through the master or through per-sheet rids.

## 2. Combat protocol (`src/net/combat.ts`)

The sources, all read-only in mxo-hd:
- `hds/world/Structures/CombatInterlock.cs`, `CombatRoundEntry.cs` and `CombatPresentation.cs`;
- `ServerPackets/CombatPackets.cs`, `PlayerPackets.cs`, `MobPackets.cs` and `AbilityPackets.cs`;
- `Client/RpcHandlers/CombatHandler.cs` and `AbilityHandler.cs`, plus `AbilityRefusals.cs`, `AbilityCooldowns.cs` and `AbilityBuffs.cs`;
- the docs `COMBAT-ROUND-ENTRIES.md`, `COMBAT-SYSTEM-ROADMAP.md`, `CLIENT-COMBAT-ACTIONS.md`, `COMBAT-STYLES.md` and `ABILITY-USE-RECORD.md`.

All integers are little-endian. A **handle** is `view u16 | spawn u16 << 16` (`handleOf`).

### Client to server (encoders)

| Record | Layout | Function |
|---|---|---|
| `81 51` | target handle u32 (retail `81 51 0f 00 51 00`) | `encodeTarget` |
| `40` | target u32, ForcedInterlock u8, WeaponToUseSlot u8 (`40 2f00 2200 01 6b` for fists) | `encodeCloseCombat` |
| `41` | target u32 (fire; retail batches `3d 01`, `41` and a companion `40`) | `encodeRangedAttack` |
| `42` | TacticalValue u16 (0 Speed, 1 Power, 2 Grab, 3 Block), TacticalTotalValue i16, TacticType u16 (0, 1 Energized, 2 Precise) | `encodeTactic` |
| `44` | `01` withdraw (rolled each round); any other value leaves at once | `encodeLeaveCombat` |
| `3d` | `01` draw/ready, `00` stand down | `encodeCombatStance` |
| `3e` | slot u8, ability u32 (0x1000 = none), IsSlot u8, IgnoreStyleUpdate u8 (close-combat style) | `encodeCombatSelection` |
| `3f` | slot u8, ability u32, IsSlot u8 (Free Attack; the server reads the same 6 bytes as slot u16 + kind u32) | `encodeFreeAttackSelection` |
| `80 b9` | the full 43-byte ability use: Id u16, Target u32, ObjectTargetCreate u32, ground 24 bytes, TargetInventorySlot u8, InvSlotOfToolUsed u8, FromPill u8, TargetMiniTeamMemberID u32. The test reproduces the native request byte for byte. | `encodeAbilityUse` / `decodeAbilityUse` |
| `81 17`, `81 4c` | take all the loot; respawn | `encodeLootAll`, `encodeRespawnRequest` |

### Server to client RPCs (`decodeCombatRpc`)

Every layout is length-checked: the decoder throws if bytes are left over, except RPC 45's 8-byte zero tail, which it keeps.

| Record | Meaning | Fields |
|---|---|---|
| `40` | close combat accepted | the request echoed with ForcedInterlock cleared |
| `4e` | ForcedCombat | `01` answers a forced interlock; `00` comes with each shot |
| `46` | target lock | handle u32, flag (01 at the fight's start, 00 at its end) |
| `47` | round state | lead 00, has-ability flag, tactic, move; `1a 00`; kind u32 (3 new round, 4 start, 6 next move changed); then `01 00 00 <flag> <tactic> <move>` or `00 00` |
| `45` | round result (89 bytes) | round u16, round+1 u16, won u8, 00, player flag/tactic/move, 00, opponent flag/tactic/move, `00000000 01`, target u32 ×2, 0 u32, result u32, combatResult i32 (withdraw margin), damage to player u16, player absorbed i16, damage to target u16, target absorbed i16, sim ms u32, 8 × 00 |
| move (in 45/47) | 16 bytes | `01`, seq u8, value u16 (= attack roll), ability u32 (0x80000000 \| id, or 0), defence roll u16, three unknown u16 |
| `80 ac` | cast bar | ability u16, 10 × 00, seconds f32 |
| `80 ba` | ability refused | ability u32, tool slot u8, error u32 (13 = wrong style), IS deficit u32, states not met u32 |
| `80 bc` | modifier record | kind u16 (0x15 tactic/style, 0x45 passive, 0x1d linked), record u16, 00, ability u32, stat u16, value i32, off u8, seconds f32 |
| `80 bd` | timer or toggle | type u8 (01 cooldown, 05 exclusive toggle), id u16, sub u8, seconds f32, start u8 |
| `81 68` | combat-log line (gunfire) | name offsets, result u32 (3 hit, 4 miss), damage, modifier, rolls, attacker-is-you, weapon goid, attacker tactic, two sized names |
| `81 19` | loot window | 6 bytes, info u32, the rest raw |

Result bits in RPC 45 (`RoundResult`):
- 0x01 one side hit, 0x04 nobody, 0x08 both, 0x20 draw;
- 0x40 finishing move, 0x100 special move, 0x200 withdraw, 0x800 opportunity attack.

The 2e system strings, including the death message 0x60000092, are chat lines and belong to Stage 5's
`parseChatLine`. Stage 5 also has short forms of 80 ac, 80 bd and 80 ba (`parseCastBar`, `parseCooldown`,
`parseRefusal`). The decoders here are the complete, length-checked versions, and Stage 5 can switch to them.

### Views

**How the 03 lists are split:** `src/net/views.ts` (Stage 4) splits them. Stage 6 adds one small hook there:
`ViewContext.parts`, a reader for each goid that has no built-in schema. `combatParts` reads the ILCombatHandler (goid 55):
- **part 01, the round record:** `<centre f64 ×3> <counter u32> <change mask u32>`, then a removal mask u32 if bit 31 is
  set, a handle u32 per set slot bit (slots 1–6), `<count u8>` and count × 121-byte entries. The final record is
  `80000000` with removal 3: both slots.
- **part 02, attributes:** only Position (`02 01 <f64 ×3>`).

**The combat init** is the master view's sized message, `01 00 02 <u16 length incl. itself>` (46 bytes without an entry,
167 with one). Its body is itself a combat-view update: `<combat view u16> 01 <round record>`. That's `decodeCombatInit`.

**The round entry** (121 bytes, `decodeRoundEntry`):

| Offset | Field |
|---|---|
| 0, 1 | slots: the first slot is the round's winner |
| 2, 4 | approach ms for each fighter |
| 6, 18 | f32 ×3 offsets from the centre (±70 units) |
| 30, 31 | facing (0 in the server's entries) |
| 32 | sequence (the client deduplicates on it) |
| 34 | startMs, relative to the combat view's StartTime |
| 38 | the second fighter's delay |
| 40, 42 | durations |
| 44 | flags (3) |
| 45–84 | five move references, each `(id u32, rid u32)`: first and second transition, main exchange, first and second recovery |
| 85 | 36 bytes of result data (the winner's and loser's rolls as u32, `0x1000` ×2; the rest undecoded) |

**Turning view events into combat events:** `combatEventsFromView` does this from views.ts events (NPC part 04, player
part 02, own view part 02). It produces:
- health, IS, IsDead, EffectID and counter, CombatantMode (0x21 ready, 0x22 idle), ConditionStateFlags (0x02 dazed,
  0x04 off balance, 0x08 staggered, 0x100000 in combat), CurrentState (NPC death 0x7fd), NoiseLevel and
  CurCombatExclusiveAbility;
- stance (own view `01 0c00` in combat, `01 0000` out of it);
- gunshots, from the state part's animation block (`<ctr> 01 0c <class> 81 00|00 10 <target>`, `81 00` = hit);
- the NPC death pose (state flags `1d`: stance 0x0d and the 7-byte 0x10 block).

## 3. Live fights on the disposable server

**Setup:**
- Proxy on 5196 with `MXO_PROXY_DB_LABEL=web6`, started in this worktree. The server ran with `MXO_MOBS=test
  MXO_MOB_WANDER=0 MXO_AGGRO=0 MXO_DEV_COMMANDS=1`; the proxy passes its environment to the server.
- The DB was `mxotest_web6_*`, dropped on shutdown.
- `tools/combat-capture.ts` (Node 20 with `--experimental-websocket`, through `src/net/client.ts`) logs in as
  WebRunner and walks next to the Blackwoods cluster (24499, 495, −1498).
- The fight: `81 51` target, `40 … 01 6b` close combat, Power after 6 s, Cheap Shot (`80 b9 c600 …`, the 43-byte form)
  3 s later.
- **Fight 1** (`?weaken 150`): to the death, then loot all.
- **Fight 2** (WinterFrost): withdraw with `44 01` instead.
- `tools/decode-combat.ts` decodes each capture with views.ts and `combat.ts`.

**Result, fight 1** (`fight1-decoded.txt`):
- **RPCs:** every combat RPC decoded with its exact layout, and none failed: 40 ×1, 4e ×1, 45 ×8, 46 ×2, 47 ×11,
  80 bc ×54, 80 bd ×2, 81 19 ×1. The other opcodes (06, 2e, 3a, 7c, 80 86, 80 b2, 80 e4–e6, 81 1a, 81 a9) belong to
  the world, chat or HUD.
- **Views:** 35 lists (3,122 bytes), 52 events, **0 parse errors, 0 bytes skipped**. That's 11 creations (goids 12,
  55, 599), 1 delete, 1 sized init, 19 own-view updates, 10 combat-view updates and 10 NPC updates.
- **Fight 2** decodes the same way: every RPC decoded, 31 lists, 0 errors.

Excerpt of the fight-1 timeline (`fight1-timeline.txt`; times from the capture start):

```
  6.10s  C>S close combat: 400b000900016b
  6.15s  4e {"op":"forcedCombat","value":1}
  6.15s  40 {"op":"closeCombatEcho","target":589835,"forcedInterlock":0,"weaponSlot":107}
  6.15s  03 own view: stance 12, conditions 0x100000 (in combat), noise 0
  6.15s  03 create combat view 12 (goid 55: Position, StartTime)
  6.16s  46 targetLock 0x9000b locked
  6.16s  47 kind 4 move Speed seq1 atk39 def68 flag3                       (opening)
  6.16s  80 bc kind 0x1d / 0x15 ability 670 stat 114 / 112 value -80 on     (CombatEffectAbility)
  6.16s  45 round 0 won 1 result 0x801 dmg→target 38 (abs -18)               (opportunity attack)
  6.16s  03 combatInit view 12 centre (24350,495,-1498) slots 1 = 0x10002 (me), 2 = 0x9000b (Blackwoods)
  6.16s  03 combatView 12 entry seq 1 start 201 approach 300 offsets ∓70 main 9062 trans 21012 | 21013
  6.16s  03 NPC 11 health 112, conditions 0x100002 (dazed)
 12.13s  80 bc Speed (1015) records off, Power (1017) records on; 47 kind 6
 15.13s  47 kind 6 … next Power seq5 ability 198 flag1                       (Cheap Shot queued)
 15.15s  80 bd timer 198 20 s start
 15.21s  45 round 2 result 0x4 (nobody hit: Cheap Shot lost the roll)
 37.66s  45 round 7 won 1 result 0x41 dmg→target 31                         (finishing move)
 37.72s  46 unlocked; NPC 11 health 0, death pose stance 13, IsDead 1, state 0x7fd
 37.72s  03 combatView 12 final record (mask 80000000, removed 1+2), position, delete view 12
 47.76s  03 own view: stance 0, conditions 0                                (out of combat 10 s later)
```

**The entries' moves**, resolved in the install's combat master (`entries-moves.txt`):
- **Fight 1:**
  - `9062 Opportunity Attack hit from 0 static`, with transitions `21012 Trans Stand-SS` / `21013 Trans Stand-SP`;
  - then `20878 SS vs SP SegC hit static:HM`, `20159 SP vs SB PegDHF blocked static`, `20227 SP vs SS PegAHL dodged
    static`…;
  - and `20217 SP vs SP PegBLF finishing move static:HM` on the kill.
  - In round 6 the NPC won, and its entry has slots 2/1 with `SS vs SP SegA hit static:HM`: the winner takes the
    first slot.
- **Fight 2:** Cheap Shot landed as move `285 CheapShot`. The withdraw round (result 0x200) played `20233 SP vs SS
  PegDHF dodged static` (see gaps).

**Every move reference in both fights resolves.** Rolls in RPC 45 match the result data (e.g. `77 00 00 00 52 00 00 00`
= 119 and 82 in round 0's entry).

**Ability loads** (master 933a8ce, test characters at level 50, memory 100):
- `tools/verify-ability-load.ts` unloaded and loaded again Head Butt 197 and Cheap Shot 198.
- The answers were `80 b3 [197]`, `80 b2 {197, level 0, slot 4}`, `80 b3 [198]` and `80 b2 {198, level 0, slot 5}`,
  with no MODAL refusal (`ability-load-check.txt`).

## 4. FX and audio (`fx_packed.fxb`, WAV)

**Result:**
- `fx_packed.fxb` decodes fully at the container, record and key level. All 3,585 effects parse with no failures, and
  **all 2,356 `ltfxmap` ids are direct keys of its index**.
- Every sound in the install plays in WebAudio after a trivial rewrap. No ADPCM decoder is needed.
- Coverage: `npx vite-node tools/probe-fx.ts`, about 3 s.

### Where the effects live

- `resource/fx/fx_packed.fxb` is rezmap rid `0x22000026` in `fx.pkb`, 7,053,241 bytes, and holds every client effect.
  The loader is client.dll 0x622ebd40 (`libltfx/iltfx_mgr.cpp`); the lookup at 0x622ebf00 logs "Requested effect
  (0x%08X) data not found in packed FX file."
- **FX ids are keys of this file's index, not rezmap rids.** The server's `0x28xxxxxx` ids and every `ltfxmap` name
  resolve here. The two namespaces overlap (`0x2200001e` is both an effect id and an `.rsa` rid), so a reference must be
  classified by its property slot, never by its value.
- mxo-hd's `data/fxlistreal.txt` is exactly this file's name table (3,585 entries).

### Container (V: client loader and all 3,585 records)

| Offset | Field |
|---|---|
| 0x000 | 128 × {u32 byte offset into the index, u32 count}; bucket = `id & 0x7f` |
| 0x400 | u32 index bytes (= 8·N) |
| 0x404 | N × {u32 effect id, u32 offset into the data} |
| next | u32 data bytes, then the data (records back to back, tiling exactly) |
| next | u8 has-names (1) |
| next | 128 × {u16 first, u16 count} name buckets (keyed by a name hash, not decoded) |
| next | u32 M, then M × {u32 string offset, u32 id} |
| next | u32 string bytes, then the strings `"library.fxl \| effect name"` |

### Effect record

| Offset | Field | Confidence |
|---|---|---|
| 0x00 | u16 version 2 | V (all records) |
| 0x02 | u16 size = record length − 42 (= 10 + 12·nEvents + keyBytes + 6·nLinks) | V |
| 0x04 / 0x06 | u16 nEvents / u16 nLinks | V |
| 0x08 | u32 flags (`0x00120000` in 99%) | U |
| 0x0c | u32 key data bytes | V |
| 0x10 | f32 (500 in 98%) | U (a cull radius?) |
| 0x14 / 0x18 / 0x1c | i32 (−1) / i32 (−1) / u32 (0 or 2) | U |
| 0x20 | f32[3] (100, 200, 100 in 93%) | I: bounding extents |
| 0x2c | f32 duration in seconds | V: at least every event time |
| 0x30 | u32 0 | — |
| 0x34 | events, 12 bytes each, sorted by time: {u16 kind (1 start, 2 end), u16 offset (start: key block offset), u16 key type, u16 key index (1-based), f32 time s} | V |
| then | the key data, then nLinks × {u16 a, u16 b, u16 0} | links I: key a is driven by key b (e.g. Auto_Move → Sprite); 16,777 links |

### Key block (runs from its start event's offset to the next block)

| Offset | Field | Confidence |
|---|---|---|
| 0x00 | u16 per-type version (Sound 2, the others 1) | V; the client checks for 2 on Sound |
| 0x02 | u16 size = block − 6 (PSys: block − 14) | V |
| 0x04 | u16 0xffff | — |
| 0x06 / 0x0a | f32 start ÷ duration / f32 length ÷ duration | V |
| 0x0e | N × {u16 kind, u16 offset}, then the value blob; property i = blob[offset_i, offset_i+1) | V (the client copies N dwords) |

Property kinds (evaluator 0x622ffa60):
- **1:** a constant raw value (331,731 in the install);
- **2:** step keys, `u16 n, n × {f32 t, value}` (none in the install);
- **3:** linear keys, same layout (20,080);
- **4:** another curve, layout not decoded (120).

### Key types

Type ids are V, from each `FX_<Type>_Factory` singleton's static data (0x62991944–0x62991cd4). Property counts marked ✓
are confirmed by `rep movsd` in the class loader; the others are the largest count that parses for every key of that
type.

| Id | Type | Props | Keys | Id | Type | Props | Keys |
|---|---|---|---|---|---|---|---|
| 1 | PSys | 14 ✓ | 3,455 | 11 | Anim_Sprite | 12 ✓ | 159 |
| 2 | Sprite | 13 ✓ | 14,508 | 12 | Light_Cone | 11 ✓ | 78 |
| 3 | PolyTrail | 13 ✓ | 74 | 13 | Lightning_Arc | 14 ✓ | 528 |
| 4 | Model_Rigid | 10 ✓ | 522 | 14 | Light_Glare | 12 ✓ | 25 |
| 5 | Model_Skel | 8 ✓ | 9 | 15 | Light_Flash | 3 | 36 |
| 6 | FX_Spawner | 4 | 530 | 16 | Light_Reflector | 3 | 44 |
| 7 | Rigid_Sphere | 12 ✓ | 10 | 17 | Camera_Shake | 5 | 34 |
| 8 | Auto_Move | 2 | 14,156 | 18 | Text | 4 | 14 |
| 9 | Sound | 19 ✓ | 3,512 | 19 | Screen_FX | 4 | 28 |
| 10 | Model_Effector | 1 | 192 | 20 | Massive_Sprite | 13 ✓ | 15 |

That's 37,929 keys in total.

### Reference slots

Measured against the rezmap.ltb type class, `(type >> 8) & 0xff`: 0x01 .rsa, 0x02 .txa, 0x1e .prop, 0x1d .comp, 0x15 .wav.

- **Render style and textures:** p1 is the render style (.rsa) and p2–p5 are textures (.txa) for PSys, Sprite,
  PolyTrail, Model_Rigid, Model_Skel, Light_Cone, Lightning_Arc, Light_Glare and Massive_Sprite. Only Model_Rigid uses
  p3–p5.
- **Anim_Sprite:** p1 is the render style; p9 is the frame list `u16 n, n × {u32 .txa, f32 frame time}`.
- **Meshes:** Model_Rigid p6 is a .prop mesh; Model_Skel p6 is a .comp.
- **FX_Spawner:** p2 is `u16 n, n × u32` other effect ids.
- **Sound:** p1 is `u16 n, n × u32 .wav rid`, one picked at random; p2 is an alternate list (V, client 0x622f4490).

| Kind | Refs | Unique | Resolve |
|---|---|---|---|
| Texture | 19,744 | 846 | 19,531 (212 missing, 1 of the wrong class) |
| Render style | 19,110 | 19 | 100% |
| Sound | 7,008 | 3,055 | 6,949 (59 missing) |
| Alt sound | 551 | 44 | 100% |
| Effect | 537 | 251 | 530 |
| Mesh | 522 | 181 | 505 |
| Skel model | 9 | 3 | 8 |

The missing textures are 45 distinct rids, mostly `0x52xxxxxx` in Sprite p2, that aren't in the install.

### Sound key (type 9; client 0x622f49c0 load, 0x622f4490 pick, 0x622f4c00 update)

| Prop | Meaning | Confidence |
|---|---|---|
| p0 | mode u32; 1 or 3 = positioned in 3D (census: 1 = 3,126, 0 = 364, 3 = 18, 2 = 4) | V |
| p1 | the wav list; one picked per play (1,202 keys have more than one variant) | V |
| p2 | alternate list, used when the owner has flag 1 and the list isn't empty | V; "flag 1 = local player" is I |
| p3 | u8 | U |
| p4 / p5 | inner / outer radius in cm, keyable, squared by the client (typically 100–500 / 1,000–3,000) | I |
| p6 / p7 | keyable floats around 1.0. p6 (+ rand[p14, p15], typically ±0.1) is applied after start; p7 (+ rand[p16, p17]) is clamped at 0 and passed at creation. Read as pitch / volume. | I |
| p8 | u32 passed to the create call (priority?) | U |
| p9 | u16 > 0 sets create flag 8 (loop) | I |
| p10 | u32 ms ÷ 1000 (delay or start offset?) | U |
| p11 | u32 | U |
| p12 | play chance: plays when rand ≤ p12 | V |
| p13 | replaces p6 for flag-1 owners when p2 is empty | V |
| p18 | u8 passed to the create call | U |

### Sound storage (whole install: 5,065 wav rids, about 7.2 hours)

All are RIFF/WAVE, and there is no ADPCM anywhere:

| Files | Where | Codec |
|---|---|---|
| 3,399 | packed | PCM mono 22,050 Hz 16-bit |
| 257 | packed | PCM stereo 22,050 Hz |
| 6 | packed | PCM mono 44,100 Hz |
| 1 | packed | PCM stereo 44,144 Hz |
| 1,396 | loose (music) | MP3-in-WAV (format tag 0x55), stereo 44,100 Hz |
| 6 | packed | MP3-in-WAV |

- The MP3 `data` chunk starts with an MPEG frame sync in all 1,402 MP3 files.
- Chunk orders: fmt + data 3,513; fmt + fact + data 1,550; 2 files have a custom `wavh` chunk first.
- **WebAudio:** `toPlayable()` (`src/formats/sound.ts`) passes canonical PCM through and rewrites the rest with a 44-byte
  header. For MP3-in-WAV it returns the `data` chunk as `audio/mpeg`, which every browser's `decodeAudioData` decodes.
  All 5,065 headers go through it cleanly.
- **Loose-file paths (for the coordinator):** loose rezmap.ltb paths are relative to `resource/` (e.g.
  `music/DroneN7.wav`), but `AssetStore.read()` opens `r.path` as it is, so every loose file (all 1,399 music WAVs)
  fails to open. `tools/probe-fx.ts` works around it by retrying with `resource/` + path. `src/assets.ts` isn't
  Stage 6's file, so it isn't fixed here. Combat sounds are all packed, so combat doesn't hit this.

### How combat sounds are referenced

1. **Server FX ids** go straight to the fxb index (V). For example, `FX_CHARACTER_LEVEL_UP` (0x280005b9) is 8.2 s of
   PSys ×5, Sprite ×2, Auto_Move ×2 and a Sound key playing `level_up_01.wav`.
2. **Animation event strings in `.ana`.** 6,922 of 9,865 .ana files carry 26,919 commands in the header area, each a
   u16 length and a string (case-insensitive, several joined by `;`):
   - `sound left_footstep / right_footstep / land_small / land_feet / bodyfall` (13,303) map to fx_footsteps
     `Footsteps_<Surface>_Left/Right`, `Lands_small_<surface>` and `Bodyfalls_<surface>`. The surfaces are Brick,
     Carpet, Concrete, Dirt, Grass, Metal, Tile and Wood, plus Barefoot, Robot and Water variants. The ground decides
     the surface; that mapping isn't decoded.
   - `mc <x>` (melee, 5,092): `dodge_swoosh`, `arm_swoosh`, `fist_swing300ms`, `hit_mf`, `block_hl`, `spin_200ms`,
     `grapple`. These map to fx_handcombat `sounds_<x>` or `fx_handcombat_<X>` (`fx_handcombat_robot_<X>` for robots).
   - `wc <x>` (weapon, 2,353): `Shot_MF` maps to `fx_weapon_bullet_impacts_Shot_MF`. `Weapon_Fire 1 RGun [NoHitFX]` is
     per weapon and isn't resolved.
   - `fx <name> [attached] [looping]` (1,208) and `StopFX <name> now` (76).
   - How many resolve by name: sound 13,291; mc 4,921 (171 don't); wc 643; fx 612 (596 don't, mostly class-specific
     names such as `cast_coder_beep`).
3. **The hit and block names form a grid, `Hit_{H,M,L}{F,B,L,R}`** (height × side). For example,
   `fx_handcombat_Hit_HF` is a single Sound key over 21 `punch_H_*` and `kick_H_*` wavs. The `_power` variants add
   PSys, Sprite and a second Sound with `hit_hvy_*`. All 100 fx_handcombat effects contain a Sound key.
4. **`.ilb` and `.moa` hold no FX references by id.** The u32 values that looked like ids turned out, from their
   context, to be other rids. The moves' sounds come from their animations' `mc` events.

### FX and audio open unknowns

- The kind-4 curve layout.
- What the non-reference properties of Sprite, PSys, the lights and Auto_Move mean (PSys p11–p13 and Auto_Move p1 are
  nested sub-tables).
- The record header bytes 0x08–0x28, and what links mean.
- The name-bucket hash.
- Whether p6/p7 are pitch/volume or the other way round.
- The footstep surface mapping and `Weapon_Fire` resolution.
- The `.ana` event time field ahead of each string (for the Stage 3 animation work).

### Recommended minimal FX and audio runtime

1. Read `0x22000026` once (7 MB) and call `parseFxPack`; the index and names parse in about 170 ms including the read.
   Decode records on demand with `parseFxRecord`, and cache them.
2. **Audio first.** Keep one AudioContext and cache AudioBuffers by wav rid (`AssetStore.read`, then `toPlayable`,
   then `decodeAudioData`). For each Sound key:
   - schedule it at its start time, and skip it if a random draw is above p12;
   - pick a random entry from p1 (p2 for the local player);
   - set `playbackRate` from p6 + rand(p14, p15), and drive a GainNode from p7 + rand(p16, p17), evaluated with
     `evalFloat` over the key's normalised time;
   - in mode 1 or 3 use a PannerNode with refDistance = p4 and maxDistance = p5 (cm to world units); set `loop` from p9.
3. Trigger effects from server FX ids and from `.ana` events (`parseAnimFxCommands`, `animCommandCandidates`,
   `FxNameIndex`). Use a fixed surface (concrete) until materials map to surfaces.
4. **Visuals later:** Sprite billboards first (render style, texture, colour track p10) and FX_Spawner recursion, then
   PSys and Auto_Move.

Files: `src/formats/fxb.ts` (pack, record, key and property decoders, float tracks and `evalFloat`, `fxReferences`,
`decodeSoundKey`, animation-command helpers, `FxNameIndex`), `src/formats/sound.ts` (`parseWav`, `toPlayable`,
`pcmWav`, `codecName`), `tests/fxb.test.ts` (8 tests), `tests/sound.test.ts` (6 tests), `tools/probe-fx.ts`.

## 5. Combat controller (`src/combat/*`)

`CombatController` takes decoded traffic and drives small interfaces (`src/combat/types.ts`):
- `AnimationSink.play(entity, clip, {fade, loop, offsetMs, keepRootMotion})`, which maps onto Stage 3's `c.play`;
- `PlacementSink.place(entity, position, yaw, {overMs})`;
- `FxSink.play(fxId, {entity})`;
- `AudioSink.playFx(fxId, {entity})`: sounds are the Sound keys of the same effect ids;
- an optional `CameraSink` for CAME and DLTM events;
- `HudSink.emit(HudEvent)`: combatStart and combatEnd, targetLock, round (outcome names, rolls, damage), nextMove,
  damage, health, IS, death, conditions, combatantMode, cast, cooldown, refused, modifier, combatLog, shot and loot.

The `80 bc` modifiers and the combat log land here as HUD events, for Stage 5 to show.

Plugging it in (`src/combat/index.ts`):
- `loadInterlock(store)` returns the `MoveSource`: the combat master, 9 MB, which parses with `animations.tbl` in
  about 0.6 s in Node.
- Pass `{ [55]: combatParts }` as `ViewContext.parts`.
- Feed `rpcRecord(bytes)` and `view(combatEventsFromView(ev, list))`.
- Call `clipEvent(entity, command)` with the `.ana` event strings Stage 3 exposes (`c.player.current?.events`):
  `mc hit_mf` becomes `fx_handcombat_Hit_MF` through `FxNameIndex`.
- No shared file needs editing to plug it in; `play.ts` was not touched.

**Choreography** (`choreography.ts`, `planEntry`):
- **Placement:** each fighter goes to centre + offset, facing the other, over its approach time.
- **Transitions:** each fighter's transition move (AGGR track) starts at the end of its approach.
- **Main exchange:** starts when the longer transition ends. AGGR goes to the first slot (the winner), DEFE to the
  second (delayed by secondDelayMs). The recovery moves come after it.
- **Camera:** CAME and DLTM events go to the camera sink.
- **Hit time:** the defender track's second clip (its reaction), or half the exchange. The client uses the
  `ability_invoke` key of the `.ana` instead (gap below).
- **Damage:** the damage from the RPC 45 that comes with the entry is shown at the hit time, or after 600 ms if no
  entry follows.
- **Sequencing:** entries are deduplicated by sequence and scheduled from the fight's anchor (the local time of the
  init). The server sends them about 200 ms ahead.
- **Late entries** start at once, with clip offsets (the client's late-time correction).
- **Teardown:** the final record or the view delete ends the fight, and the last exchange plays out.

**Choosing an exchange:** the live game doesn't need to, since the server names every move. `exchange.ts`
`chooseExchange` mirrors the server's choice from `<style><tactic> vs <style><tactic>:<Hit|Dodged|Finishing
Moves>:<HH|HM|MM>`, static moves first, falling back to Self-Defense. It's there for previews and tests;
`openingTransition` gives `Trans Stand-<style><tactic>`.

**Tests:** `tests/combat-controller.test.ts` (7) uses a fake clock and fake sinks to cover:
- placement and facing, and transition → exchange → hit sequencing;
- damage timing, sequence deduplication, late-entry offsets and the fallback damage timer;
- HUD routing, effect-counter deduplication to FX and audio, clip events by name, DLTM, and the local exchange choice.

**Replay on real data** (`tools/replay-combat.ts`; `fight1-replay.txt`, `fight2-replay.txt`): both live captures go
through the controller on a simulated clock, with the install's ILDB and the fighters' Stage 3 models (WebRunner from
his RSI, each NPC from the `.moa` rid in its RSIDescription).

| Check | Fight 1 | Fight 2 |
|---|---|---|
| Round entries planned | 8 | 7 |
| Missing moves / animation ids | 0 / 0 | 0 / 0 |
| Late entries | 0 | 0 |
| Clips played that are on the fighter's model | 99 / 99 | 78 / 78 |
| … and that bind (`model.loadClip`) | 99 | 78 |

Example sequence (fight 1, opening, ms from the capture start):
- 6364: place WebRunner at (24280, 495, −1498), yaw 90°, and Blackwoods at (24420, …), yaw −90°, over 300 ms;
- 6664: `Stand_iLb` on both;
- 7164: `i_iLb_SSLb` / `i_iLb_SPLb`;
- 7664: `SP_A_SR_SPLb_PegAHL_F50`;
- 8330: `V_D_SR_HitFromHL_Prone` on the NPC, and its −38 damage at 8664.

**Clip coverage on real models:**
- The combat master references 2,516 distinct animation ids, and all 2,516 have a name.
- On every model in the capture, **2,516 / 2,516 resolve** in `model.clips`: WebRunner (small_male), WinterFrost,
  Trainman, Blackwoods (blackwood-1-2), Winter Helper and Smithling.
- **All 2,516 bind on the player body in 1.1 s.**
- Across every `.ilb` file the agent count is 2,940 ids, of which 2,936 resolve by name (section 1). The 4 that don't
  are id 0, two names with stray spaces, and one clip without an `.ana`; none of them is in the master.

## 6. What the client data and mxo-hd can't tell (no more retail captures: documented, not guessed)

- **Hit timing inside an exchange.** The client times the hit with the aggressor animation's `ability_invoke` key
  (62659db0). That key is an `.ana` event, so it needs Stage 3's event times; the controller uses the reaction-clip
  estimate until then.
- **The client's exact entry scheduling** (625f6580): how approach, transition and duration combine, and what flag
  bits 0x01/0x02 do. The plan above fits the server's entries, but the client arithmetic hasn't been traced.
- **The 36-byte result data:** beyond the rolls and `0x1000 ×2`, the timed tactical/ability/style/result parameters
  (625f4ed0) are undecoded. The server writes zeros, so the live traffic can't show them.
- **Facing bytes 30/31:** always 0 from the server. The controller faces the fighters at each other.
- **The three unknown u16s in each move** of RPC 45/47 (the server sends random numbers there), and RPC 4f
  vulnerabilities (all zeros in the captures).
- **The NPC death pose block** (`01 0100 2b00 2500`): the server copies retail. Whether those u16s are
  animations.tbl ids isn't established, so the controller reports a death and plays no guessed clip.
- **ILDB unknowns** (section 1): what the GRID bits mean, rule combination, and camera param +0x14. Selection is
  server-side, so they matter only for a local fallback.
- **FX unknowns** (section 4): the kind-4 curves, most non-reference properties, and the surface mapping for
  footsteps.
- **Bystanders:** observers get the same entries (mxo-hd `CombatPresentation`). That's untested here: one client per
  fight.

## Server proposals

Not made; for the mxo-hd side to consider.

1. **Withdraw rounds should play a Withdraw move.**
   - The successful withdraw round (RPC 45 result 0x200) went out with an ordinary tactic exchange: `20233 SP vs SS
     PegDHF dodged static` (fight 2, `entries-moves.txt`).
   - The ILDB has a `Withdraw` group of 48 moves, flagged TRANSITION, e.g. 23965–23967 `Withdraw Sideroll SS/SP/SD`.
     mxo-hd already exports those three. 876 rules also carry the event `withdraw`.
   - So `CombatAnimations.Choose` should pick the move matching the withdrawer's style and tactic when the result has
     0x200.
   - Evidence: the ILDB census (section 1) and the fight 2 decode.
2. **(Resolved, docs/COMBAT.md: it was an unsolicited WebSocket Pong that Node 20 reports as `data === null`.)**
   **The proxy sometimes sends a bare `null` WebSocket frame** (3 times in each 50 s capture). `ProxyClient` (Stage 2)
   throws on it, so `tools/combat-capture.ts` filters such frames. This is proxy-side, not hds:
   - probably a null event serialised by `BrowserSession`;
   - the fix is either skipping null messages in `PumpLoopAsync` or guarding `client.ts`;
   - both files belong to other stages, so neither is changed here.
3. **(Resolved on master by Stage 1.)** **AssetStore loose files.** Loose rezmap paths are relative to `resource/` (section 4). `src/assets.ts` isn't
   Stage 6's file, so it isn't changed here.

## Shared-file edits

- `src/net/views.ts`: an additive `ViewContext.parts` hook (a reader per goid, `PartsReader`), passed through to the
  guess, look-ahead and resync contexts. Without a reader the behaviour is unchanged.
- Nothing else shared was edited: not `play.ts`, `render/*`, `world/*`, `protocol.ts` or `ui/*`. An earlier
  `MXO_PROXY_SERVER_ENV` addition to `proxy/DevServer.cs` was dropped: master's DB-label fix made it unnecessary, and
  the proxy's own environment already reaches the server.

## Next steps

Done in the combat branch (docs/COMBAT.md): steps 1–4 below, wired into play.html with an e2e fight.

1. Plug the controller into `play.ts` with Stage 3 characters (entity = view id) and the Stage 5 HUD. Send the
   player's actions with the encoders: target, `40`, `42`, `44 01`, `80 b9`.
2. Feed Stage 3's `.ana` events to `clipEvent`, and replace `hitTime` with the `ability_invoke` key time.
3. A WebAudio `AudioSink` from `fxb.decodeSoundKey` and `sound.toPlayable`, as section 4 recommends; Sprite
   billboards next.
4. Ranged combat: `41` with `3f` selection, and own-view and NPC shot actions. These are decoded and tested on the
   mxo-hd layouts, but no gun fight was captured (the test character has no gun equipped).
