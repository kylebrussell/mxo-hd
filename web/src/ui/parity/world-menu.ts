/**
 * 3D world right-click context menu (`PopupMenu.uia`), as `client.dll` 7.6005 builds and orders it:
 *  - `viewcursor.cpp`: `0x620a28a0` opens `PopupMenu.uia` (`Popup_Frame`, rid `0x020000a1`, view 4) at the cursor,
 *    `0x620a18e0` fills up to `0xf` (15) rows (`AcC1`..`AcCF` at `0x6298ac24`, 22 px height per row at `0x6207bcce`,
 *    `Popup_Icon_More` hidden at `0x6207bb67`).
 *  - `BuildObjectActionList` (`0x620a2d80`) walks each component on the object:
 *      - Component type 5 (`Usable` / GOB `InteractionComponent`, `0x620a2e56`): adds the GOB `NameID` action
 *        (e.g. `NPC_BASE` `UseSearch` `0x01000032` "Search" on corpses, `NPC_BASE_VENDOR` `UseBuy` `0x01000349` "Buy",
 *        `Collector_*` `Usable` `0x01000031` "Talk", `Subway Car` / `ElevatorPanel` / `NPC_MissionContact` `0x01000004`
 *        "Use", `Door` `0x01000033` "Open" / `0x01000034` "Close", mission `Talk`/`Get`/`Give`/`Open`/`Hack`/`Take`).
 *        A `Defaultable` GOB interaction (`[edi + 0xb4]` at `0x620a2f0b`) becomes the default action first.
 *      - Component vtable `+0xb4` (`GetContextActions`, `0x620a2fef`, `push_back` at `0x625ae8a0`):
 *          - `CombatComponent` (`0x625fb0f0`): `TbFr` (`0xb200000d` "Fire!", when a ranged weapon is loaded) and
 *            `TbFC` (`0x01000019` "Close Combat") on living attackable targets when not already in combat.
 *          - `CharacterComponent` (`0x625af980`): `DPIn` (`0x28000080` "Details") and `ChTT` (`0x0200012c` "Send a /tell")
 *            on other players.
 *          - `SocialComponent` (`0x62633ab0`): `MTIT` (`0x02000050` "Recruit to Mission"), `CrRc` (`0x0200004f`
 *            "Recruit to Crew"), and `FRec` (`0x0200004e` "Recruit to Faction") when eligible.
 *  - `PickDefaultAction` (`0x6209a9c0`) promotes the highest-priority FourCC to index 0 when no `Defaultable` GOB
 *    interaction claimed it: `SVOp` > `TbFr` > `TbFC` > `DPIn` > `DAIn`.
 */

export const WORLD_MENU_LAYOUT = { key: 'worldMenu', rid: 0x020000a1, file: 'PopupMenu', root: 'Popup_Frame' } as const;

/** PopupMenu.uia row height (client.dll 0x6207bcce: push 0x16), vertical frame border (172 - 160), and item cap (0x620a194a). */
export const WORLD_MENU_ROW_HEIGHT = 22;
export const WORLD_MENU_FRAME_PAD = 12;
export const WORLD_MENU_MIN_WIDTH = 140;
export const WORLD_MENU_MAX_ITEMS = 15;

/** Stock `stringtable_client.sta` (0x02000016) IDs proven from `client.dll` + `gameobjects.gob`. */
export const WORLD_MENU_STR = {
  search: 0x01000032,         // NPC_BASE UseSearch/NameID ("Search")
  fire: 0xb200000d,           // CombatComponent TbFr ("Fire!")
  closeCombat: 0x01000019,    // CombatComponent TbFC ("Close Combat")
  follow: 0x3a000034,         // CharacterComponent CFlw ("Follow"), PARITY-GAPS #36
  details: 0x28000080,        // CharacterComponent DPIn ("Details")
  tell: 0x0200012c,           // CharacterComponent ChTT ("Send a /tell")
  trade: 0xaa000079,          // Trade ("Trade")
  recruitMission: 0x02000050, // SocialComponent MTIT ("Recruit to Mission")
  recruitCrew: 0x0200004f,    // SocialComponent CrRc ("Recruit to Crew")
  recruitFaction: 0x0200004e, // SocialComponent FRec ("Recruit to Faction")
  buy: 0x01000349,            // NPC_BASE_VENDOR UseBuy/NameID ("Buy")
  talk: 0x01000031,           // NPC_BASE TextUsable/NameID & Collector_* Usable/NameID ("Talk")
  get: 0x01000046,            // NPC_BASE UseGiver/NameID ("Get")
  give: 0x01000035,           // NPC_BASE UseTaker/NameID ("Give")
  use: 0x01000004,            // Subway Car / ElevatorPanel / NPC_MissionContact Usable/NameID ("Use")
  open: 0x01000033,           // Door OpenUsage/NameID ("Open")
  close: 0x01000034,          // Door CloseUsage/NameID ("Close")
  openObj: 0x0100034d,        // Mission object OpenUse/NameID ("Open")
  hack: 0x01000047,           // Mission object HackUsable/NameID ("Hack")
  take: 0x0100001b,           // Mission object GetUsable/NameID ("Take")
} as const;

export type WorldMenuAction =
  | 'search'
  | 'fire'
  | 'closeCombat'
  | 'follow'
  | 'details'
  | 'tell'
  | 'trade'
  | 'recruitMission'
  | 'recruitCrew'
  | 'recruitFaction'
  | 'buy'
  | 'talk'
  | 'get'
  | 'give'
  | 'use'
  | 'open'
  | 'close'
  | 'openObj'
  | 'hack'
  | 'take';

export type WorldMenuMissionUse = 'talk' | 'get' | 'give';

export type WorldMenuTarget =
  | {
      kind: 'npc';
      view: number;
      spawn: number;
      goid: number;
      name: string;
      isDead: boolean;
      streetContact?: boolean;
      missionActions?: readonly WorldMenuMissionUse[];
      hostile?: boolean;
    }
  | {
      kind: 'player';
      view: number;
      spawn: number;
      name: string;
      isDead: boolean;
      pvp: boolean;
      crewId?: number;
      factionId?: number;
      teamId?: number;
    }
  | { kind: 'mission-object'; view: number; spawn: number; name: string }
  | { kind: 'subway-car'; view: number; spawn: number; name: string }
  | { kind: 'vendor'; mxoId: number; name: string }
  | { kind: 'collector'; mxoId: number; name: string }
  | { kind: 'panel'; mxoId: number; name: string }
  | { kind: 'door'; mxoId: number; name: string; doorOpen: boolean };

export interface WorldMenuContext {
  /** True when the player has a ranged weapon / Free Fire slot ready (`[0x629eabac] != 0` at `0x625fb1df`). */
  hasRangedWeapon?: boolean;
  /** True when the player is already interlocked in combat (`0x625fb118..3f` omits new combat starters). */
  inFight?: boolean;
  /** True when the player is dead. */
  selfDead?: boolean;
  /** True when the player's own PvP flag is enabled. */
  selfPvp?: boolean;
  /** View id of a player we are currently dueling, if any. */
  duelingWith?: number | null;
  /** True when we are not already in a team with the target player (can send `MTIT` team invite). */
  canInviteTeam?: boolean;
  /** True when we are a crew captain/first mate with open crew slots (`0x62633ba4..e6`). */
  canRecruitCrew?: boolean;
  /** True when we are a faction leader able to recruit crews (`0x62633c47..b4`). */
  canRecruitFaction?: boolean;
  /** [parity] #36 CanFollow 0x6221dd60(target, -1) passes (./follow.ts). */
  canFollow?: boolean;
}

export interface WorldMenuItem {
  readonly action: WorldMenuAction;
  /** `client.dll` FourCC (`TbFr`, `TbFC`, `DPIn`, `ChTT`, `MTIT`, `CrRc`, `FRec`, or `NoOp` for GOB `Usable`s). */
  readonly fourcc: string;
  /** `stringtable_client.sta` ID. */
  readonly str: number;
  readonly fallback: string;
  readonly enabled: boolean;
  /** GOB `Usable/Defaultable` flag (`0x620a2f0b`): claims index 0 before `PickDefaultAction` (`0x6209a9c0`). */
  readonly defaultable?: boolean;
}

/** `client.dll 0x6209a9f9..0x6209aa15` default-action priority table (`PickDefaultAction`). */
const DEFAULT_PRIORITY = ['SVOp', 'TbFr', 'TbFC', 'DPIn', 'DAIn'] as const;

/** Picks the default action index per `client.dll 0x620a2f0b` (first `defaultable`) + `0x6209a9c0` (`PickDefaultAction`). */
export function pickDefaultWorldAction(items: readonly WorldMenuItem[]): number {
  if (!items.length) return -1;
  const def = items.findIndex((i) => i.defaultable);
  if (def >= 0) return def;
  let bestIdx = 0;
  let bestRank: number = DEFAULT_PRIORITY.length;
  for (let i = 0; i < items.length; i++) {
    const rank = DEFAULT_PRIORITY.indexOf(items[i].fourcc as (typeof DEFAULT_PRIORITY)[number]);
    if (rank >= 0 && rank < bestRank) {
      bestRank = rank;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Builds the stock 7.6005 world right-click menu items for `target`, with the default action promoted to index 0. */
export function buildWorldMenuItems(target: WorldMenuTarget, ctx: WorldMenuContext = {}): WorldMenuItem[] {
  const raw: WorldMenuItem[] = [];
  const add = (
    action: WorldMenuAction,
    fourcc: string,
    str: number,
    fallback: string,
    opts: { enabled?: boolean; defaultable?: boolean } = {},
  ) => {
    raw.push({ action, fourcc, str, fallback, enabled: opts.enabled ?? true, defaultable: opts.defaultable });
  };

  switch (target.kind) {
    case 'npc': {
      if (target.isDead) {
        // NPC_BASE UseSearch (0x01000032, Defaultable = 1) -> 80 c7 <view> <spawn> 05 00
        add('search', 'NoOp', WORLD_MENU_STR.search, 'Search', { enabled: !ctx.selfDead, defaultable: true });
        break;
      }
      if (target.streetContact) {
        // NPC_MissionContact Usable/NameID 0x01000004 ("Use") -> 80 c7 <view> <spawn> 02 00
        add('use', 'NoOp', WORLD_MENU_STR.use, 'Use', { defaultable: true });
        break;
      }
      if (target.missionActions?.length && !target.hostile) {
        for (let i = 0; i < target.missionActions.length; i++) {
          const u = target.missionActions[i];
          if (u === 'talk') add('talk', 'NoOp', WORLD_MENU_STR.talk, 'Talk', { defaultable: i === 0 });
          else if (u === 'get') add('get', 'NoOp', WORLD_MENU_STR.get, 'Get', { defaultable: i === 0 });
          else if (u === 'give') add('give', 'NoOp', WORLD_MENU_STR.give, 'Give', { defaultable: i === 0 });
        }
        break;
      }
      // Living attackable NPC: CombatComponent::GetContextActions (0x625fb0f0)
      if (!ctx.inFight && !ctx.selfDead) {
        if (ctx.hasRangedWeapon) add('fire', 'TbFr', WORLD_MENU_STR.fire, 'Fire!');
        add('closeCombat', 'TbFC', WORLD_MENU_STR.closeCombat, 'Close Combat');
      }
      break;
    }

    case 'player': {
      const canAttack =
        !target.isDead &&
        !ctx.selfDead &&
        !ctx.inFight &&
        ((!!ctx.selfPvp && target.pvp) || (ctx.duelingWith != null && ctx.duelingWith === target.view));
      if (canAttack) {
        if (ctx.hasRangedWeapon) add('fire', 'TbFr', WORLD_MENU_STR.fire, 'Fire!');
        add('closeCombat', 'TbFC', WORLD_MENU_STR.closeCombat, 'Close Combat');
      }
      // CharacterComponent::GetContextActions (0x625af980): Follow first when CanFollow passes (0x625af9d9)
      if (ctx.canFollow) add('follow', 'CFlw', WORLD_MENU_STR.follow, 'Follow');
      add('details', 'DPIn', WORLD_MENU_STR.details, 'Details');
      add('tell', 'ChTT', WORLD_MENU_STR.tell, 'Send a /tell');
      if (!target.isDead && !ctx.selfDead) add('trade', 'NoOp', WORLD_MENU_STR.trade, 'Trade');
      // SocialComponent::GetContextActions (0x62633ab0)
      if (ctx.canInviteTeam) add('recruitMission', 'MTIT', WORLD_MENU_STR.recruitMission, 'Recruit to Mission');
      if (ctx.canRecruitCrew && !target.crewId) add('recruitCrew', 'CrRc', WORLD_MENU_STR.recruitCrew, 'Recruit to Crew');
      if (ctx.canRecruitFaction && !!target.crewId && !target.factionId) {
        add('recruitFaction', 'FRec', WORLD_MENU_STR.recruitFaction, 'Recruit to Faction');
      }
      break;
    }

    case 'mission-object':
      add('openObj', 'NoOp', WORLD_MENU_STR.openObj, 'Open', { defaultable: true });
      add('hack', 'NoOp', WORLD_MENU_STR.hack, 'Hack');
      add('take', 'NoOp', WORLD_MENU_STR.take, 'Take');
      break;

    case 'subway-car':
      add('use', 'NoOp', WORLD_MENU_STR.use, 'Use', { defaultable: true });
      break;

    case 'vendor':
      add('buy', 'NoOp', WORLD_MENU_STR.buy, 'Buy', { defaultable: true });
      break;

    case 'collector':
      add('talk', 'NoOp', WORLD_MENU_STR.talk, 'Talk', { defaultable: true });
      break;

    case 'panel':
      add('use', 'NoOp', WORLD_MENU_STR.use, 'Use', { defaultable: true });
      break;

    case 'door':
      if (target.doorOpen) add('close', 'NoOp', WORLD_MENU_STR.close, 'Close', { defaultable: true });
      else add('open', 'NoOp', WORLD_MENU_STR.open, 'Open', { defaultable: true });
      break;
  }

  const capped = raw.slice(0, WORLD_MENU_MAX_ITEMS);
  const def = pickDefaultWorldAction(capped);
  if (def > 0) {
    const [top] = capped.splice(def, 1);
    capped.unshift(top);
  }
  return capped;
}

/** Popup_Frame width and height for `labels` (22 px per row + 12 px border; width grows for long labels). */
export function worldMenuFrameSize(labels: readonly string[]): { w: number; h: number } {
  const longest = labels.reduce((m, s) => Math.max(m, s.length), 0);
  const w = Math.max(WORLD_MENU_MIN_WIDTH, Math.min(220, Math.ceil(longest * 7.2) + 28));
  const h = WORLD_MENU_FRAME_PAD + Math.max(1, labels.length) * WORLD_MENU_ROW_HEIGHT;
  return { w, h };
}

/** Places `Popup_Frame` at the cursor (`client.dll 0x620a28f2`), clamped inside the viewport. */
export function placeWorldMenu(
  cursor: { x: number; y: number },
  popup: { w: number; h: number },
  screen: { w: number; h: number },
): { x: number; y: number } {
  const maxX = Math.max(0, screen.w - popup.w);
  const maxY = Math.max(0, screen.h - popup.h);
  const x = Math.max(0, Math.min(maxX, Math.round(cursor.x)));
  const y = Math.max(0, Math.min(maxY, Math.round(cursor.y)));
  return { x, y };
}
