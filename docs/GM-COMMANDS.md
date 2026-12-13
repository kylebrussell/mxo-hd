# GM accounts and `?` chat commands

Every chat line that starts with `?` goes to `ChatCommandsHelper.parseCommand` (`hds/world/Helpers/ChatHelper.cs`) instead of
being said in chat. Before anything there runs, one gate (`CommandGate.Admit`, `hds/world/Helpers/CommandGate.cs`) decides.
It denies by default.

A command runs when either of these is true:

1. **The account's GM level covers it.** The level is `users.gm_level` of the account that owns the character. A character
   listed in `MXO_GM_CHARACTER_IDS` counts as level 2 (game master).
2. **The server is a dev/test server.** That means all of the following:
   - `MXO_ENV` isn't `production` (or `prod`);
   - `MXO_COMMAND_GATE` isn't `strict`;
   - `MXO_DEV_COMMANDS=1` is set, or the database is a disposable `mxotest_*` one (the `QaLoadout` convention).

   Headless scenarios, NativeQa and the web dev proxy all run on `mxotest_*` databases, so they behave exactly as before.

When neither is true, the player gets the system line `You can't use ?<command>.` and nothing else happens. The refusal goes
to the debug log. Each command a GM runs because of their level is written to the server log, with the GM's name, character
id and level, for example `[GM] Ghost (char 110, game master) ran ?gotopos`.

The gate only decides who may start a command. Commands that already required `MXO_DEV_COMMANDS=1` or a QA flag (`?additem`,
`?tp`, `?qaload` ...) still require it, even for an admin. Production refuses those flags at startup (see below), so in
production they stay off for everyone.

## Levels

| `gm_level` | Name | May run |
|---|---|---|
| 0 | player | no `?` commands (stock players had none; `/` commands are client RPCs and aren't affected) |
| 1 | moderator | `?kick`, `?mute`, `?unmute`, `?announce`, `?modhelp` (see Moderation below) |
| 2 | game master | moderator commands, plus `?ban`, `?unban` and `?maintenance`; moving, looks, animation, saving, death and standing on **their own** character; GM snoop (`81 57/59/5b`) |
| 3 | admin | everything: world-wide broadcasts, spawning, raw packets, and every dev/QA command (which still need their dev flags) |

Grant a level with SQL; it takes effect within 30 seconds (the gate caches it per session):

```sql
UPDATE users SET gm_level = 2 WHERE username = 'SomeGM';
```

`users.gm_level` (`TINYINT UNSIGNED NOT NULL DEFAULT 0`) is in `SQL/reality_hd.sql`. Existing databases get it at startup
(`AccountStore.EnsureSchema`). New accounts, including sign-ups, are level 0.

## Strict gate on a test database

`MXO_COMMAND_GATE=strict` applies the production gate on any server, `mxotest_*` included, without the rest of production
mode. Native QA uses it to check that a level-0 character is refused in the stock client.

## Production guard

With `MXO_ENV=production` (`hds/shared/DeploymentEnvironment.cs`), `DevFlagGuard` (`hds/shared/DevFlagGuard.cs`) stops the
server before it opens a port if any of these is on (any value except empty, `0`, `false` or `off`):

- `MXO_DEV_*`: `MXO_DEV_COMMANDS`, `MXO_DEV_ANY_PASSWORD` ...;
- `MXO_DROP_*`, the packet-drop tests;
- `MXO_TUTORIAL_WARP` and `MXO_DUAL_SMG_CONE_POSITION`;
- any `MXO_*` variable with a `QA`, `FIXTURE` or `PROBE` word in its name, such as `MXO_ABILITY_REFUSAL_QA`,
  `MXO_QA_JUMP_REDIRECT` or `MXO_COMBAT_FIXTURE_WEAPONS`.

The refusal names every variable it found.

## Every `?` command

The second column is the level the gate needs. Commands not in this table, including any added later, need **admin**.
"Also needs" lists the check each command makes after the gate.

## Moderation

These commands act on other players. A GM may only act on an account **below their own level**. For example, a moderator
can't kick another moderator or an admin. Characters in `MXO_GM_CHARACTER_IDS` count as game masters when they are the
target too. Targets are character handles, case-insensitive, online or not. A ban or mute applies to the whole account
that owns the character.

| Command | Level | What happens |
|---|---|---|
| `?kick <handle> [reason]` | 1 | The player gets a modal notice. Their session then ends the way a confirmed quit (`80 fe 00`) does: trade, auras and drains are cleaned up, the character is saved and set offline, the jack-out finish is sent, and the session is released at once. They can log in again. |
| `?mute <handle> <30m\|2h\|1d> [reason]` | 1 | Sets `users.mute_until`. Area, shout, emote, room and group chat from the account is dropped. Tells get the stock "not sent" answer. The speaker sees `You are muted for another N minutes.` The mute survives relogs until it ends. |
| `?unmute <handle>` | 1 | Clears the mute at once. |
| `?announce <text>` | 1 | A broadcast system line to every player online. |
| `?modhelp` | 1 | Lists the commands available at the caller's level. |
| `?ban <handle> <30m\|2h\|7d\|1w\|perm> [reason]` | 2 | Sets `account_status = 1`, plus `ban_until` (UTC; NULL means permanent) and `ban_reason`. Every online character of the account gets a modal notice ("suspended for 1 hour") and is disconnected as with `?kick`. Auth then refuses the login with the stock banned reply, and Margin refuses an old ticket. Once `ban_until` has passed, login works again without any edit (`AccountStore.EffectiveStatusSql`). |
| `?unban <handle>` | 2 | Clears a ban (status 1 to 0). A disabled account (status 2) is left alone. |
| `?maintenance <minutes> [text]` | 2 | A broadcast and a modal to everyone online: "The server will go down for maintenance in N minutes. text". |

### From the server console

The host can run the same commands on the server's standard input, without the `?`. For example, `kick Griefer spam`,
`ban Griefer 7d botting`, `unban Griefer`, `mute Griefer 1h`, `announce Restart at noon` or `maintenance 10`.

- The console uses the stdin operator console that `shutdown` and `online` use (`hds/shared/ServerLifecycle.cs`).
- It can't be reached over the network. Whoever runs the process is the operator.
- It acts above every account level, so it can moderate admins too.
- It is logged as `console` (character 0).
- `help` lists everything.

Durations take `s`, `m`, `h`, `d` or `w`. A bare number means minutes. The longest is 3650 days; use `perm` for a permanent
ban.

Every action is written to the server log, for example `[MOD] Ghost (char 110) banned Griefer (account 51) for 1 hour:
botting`. It is also stored in the `moderation_log` table: time (UTC), GM character and name, action, target account and
handle, until, and reason. `AccountStore.EnsureSchema` adds that table and the `users` columns `ban_until`, `ban_reason`
and `mute_until` to existing databases; `SQL/reality_hd.sql` has them too.

### Game master (2): the GM's own character

| Command | What it does | Also needs |
|---|---|---|
| `?gotopos x y z` | teleport self | none |
| `?org <0-5>` | set own organization (writes `characters`) | none |
| `?rep <zion\|machine\|mero> <n>` | set own reputation (writes `characters`) | none |
| `?rsi <part> <n>`, `?updatersi` | change or resend own appearance | none |
| `?moa <hex>` | change own MOA | none |
| `?playanim <4 hex>`, `?playmove <2 digits>`, `?playfx <hex>` | play an animation, move or FX on self | none |
| `?save` | save own character and mission checkpoint | none |
| `?die` | run own death | none |

### Admin (3): world-wide, spawning, raw packets

These used to be open to everyone.

| Command | What it does | Also needs |
|---|---|---|
| `?message <word>` | one-word system message to every player (legacy; moderators use `?announce`) | none |
| `?mob` | legacy test mob spawn (throws; kept for reference) | none |
| `?spawnobject <goid>` | spawn a game object at own feet | none |
| `?send`, `?sendrpc` | send `packet.txt` / `rpcpacket.txt` from the server's working directory to self | the file |
| `?checkrpc`, `?testrpc` | legacy RPC probes to self | none |
| `?fix <n>` | reset own RPC counter n times (now capped at 65536) | none |

`?message`, `?moa`, `?playfx`, `?updatersi`, `?send`, `?sendrpc`, `?mob`, `?checkrpc` and `?testrpc` now match their exact
name. Before, a substring or prefix was enough, so `?sendrpc` also ran `?send` and `?mobius` ran `?mob`.

### Admin (3): dev and QA commands

These already refused unless their dev or QA switch was set. The gate adds the GM level on top.

| Commands | Also needs |
|---|---|
| `?contact`, `?missionobject`, `?objstate`, `?trapobj`, `?hackconstruct`, `?objtest`, `?missionfloor`, `?modal`, `?ask`, `?fxdone`, `?elevator`, `?sector`, `?tp`, `?stuck`, `?tactic`, `?additem`, `?addexp`, `?weaken`, `?tradebot`, `?subway`, `?mailbot`, `?duelbot`, `?stealth`, `?stealthbot`, `?pet`, `?socialbot`, `?killtarget`, `?pvpflag`, `?pvpability`, `?lootroll`, `?lootitems`, `?iteminfo`, `?exileweakness`, `?health`, `?dismissbuff`, `?codeupload`, `?compile`, `?utilitylocator`, `?utilitystatus`, `?utilitymap`, `?utilityobject`, `?spawndatanode`, `?clientactions` | `MXO_DEV_COMMANDS=1` |
| `?qarevive`, `?missionpersist`, `?qaload`, `?qaunload` | `MXO_DEV_COMMANDS=1` and an `mxotest_*` database (`QaLoadout.Allowed` and similar) |
| `?missionnpc`, `?missionnpcs`, `?progression`, `?missionphase`, `?jret`, `?abilityacquisition`, `?abvendor`, `?abilityrefusal`, `?safefloor`, `?posterboxfloor`, `?missionpresentation`, `?ingresspause`, `?ghoststrike`, `?severstate`, `?sneakproc`, `?openermove`, `?rangedcontest`, `?openerfail`, `?pistolproc`, `?deadlyproc`, `?traproll`, `?sixthroll`, `?holywater`, `?combatdepth`/`?cd`, `?compilesession`, `?writersession` | each command's own check: `MXO_DEV_COMMANDS=1`, often with an `mxotest_*` database or a QA switch |

The unit tests (`tests/hds.Tests/CommandGateTests.cs`) list every command above. They check that none is open to a level-0
or level-1 account outside a dev/test server.
