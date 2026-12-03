import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  WORLD_MENU_FRAME_PAD,
  WORLD_MENU_MAX_ITEMS,
  WORLD_MENU_MIN_WIDTH,
  WORLD_MENU_ROW_HEIGHT,
  WORLD_MENU_STR,
  buildWorldMenuItems,
  pickDefaultWorldAction,
  placeWorldMenu,
  worldMenuFrameSize,
  type WorldMenuItem,
} from '../src/ui/parity/world-menu';
import { NodeFS } from '../tools/nodefs';
import { AssetStore } from '../src/assets';
import { STA, parseSta } from '../src/ui/install/sta';

describe('world-menu (client.dll 0x620a2d80 / 0x6209a9c0)', () => {
  it('shows Search (0x01000032) as the sole default action on dead NPC corpses', () => {
    const items = buildWorldMenuItems(
      { kind: 'npc', view: 55, spawn: 2, goid: 599, name: 'Exile', isDead: true },
      { hasRangedWeapon: true },
    );
    expect(items.map((i) => i.action)).toEqual(['search']);
    expect(items[0].str).toBe(WORLD_MENU_STR.search);
    expect(items[0].enabled).toBe(true);
    expect(items[0].defaultable).toBe(true);
  });

  it('disables Search when the player is dead', () => {
    const items = buildWorldMenuItems(
      { kind: 'npc', view: 55, spawn: 2, goid: 599, name: 'Exile', isDead: true },
      { selfDead: true },
    );
    expect(items).toHaveLength(1);
    expect(items[0].action).toBe('search');
    expect(items[0].enabled).toBe(false);
  });

  it('shows Fire! then Close Combat on living NPCs when a ranged weapon is loaded, and Close Combat only without one', () => {
    const npc = { kind: 'npc', view: 42, spawn: 1, goid: 599, name: 'Watchman', isDead: false } as const;
    const ranged = buildWorldMenuItems(npc, { hasRangedWeapon: true });
    expect(ranged.map((i) => [i.action, i.fourcc, i.str])).toEqual([
      ['fire', 'TbFr', WORLD_MENU_STR.fire],
      ['closeCombat', 'TbFC', WORLD_MENU_STR.closeCombat],
    ]);
    const melee = buildWorldMenuItems(npc, { hasRangedWeapon: false });
    expect(melee.map((i) => [i.action, i.fourcc, i.str])).toEqual([
      ['closeCombat', 'TbFC', WORLD_MENU_STR.closeCombat],
    ]);
    // Already in combat: CombatComponent::GetContextActions (0x625fb118..3f) omits combat starters
    expect(buildWorldMenuItems(npc, { hasRangedWeapon: true, inFight: true })).toEqual([]);
  });

  it('builds stock street contact, mission NPC, and mission object actions', () => {
    const contact = buildWorldMenuItems({
      kind: 'npc', view: 10, spawn: 1, goid: 6520, name: 'Contact', isDead: false, streetContact: true,
    });
    expect(contact.map((i) => [i.action, i.str])).toEqual([['use', WORLD_MENU_STR.use]]);

    const mNpc = buildWorldMenuItems({
      kind: 'npc', view: 11, spawn: 1, goid: 599, name: 'Informant', isDead: false, missionActions: ['talk', 'get', 'give'],
    });
    expect(mNpc.map((i) => [i.action, i.str])).toEqual([
      ['talk', WORLD_MENU_STR.talk],
      ['get', WORLD_MENU_STR.get],
      ['give', WORLD_MENU_STR.give],
    ]);

    const obj = buildWorldMenuItems({ kind: 'mission-object', view: 12, spawn: 1, name: 'Computer' });
    expect(obj.map((i) => [i.action, i.str])).toEqual([
      ['openObj', WORLD_MENU_STR.openObj],
      ['hack', WORLD_MENU_STR.hack],
      ['take', WORLD_MENU_STR.take],
    ]);
  });

  it('builds player social & PvP actions following CharacterComponent + SocialComponent + CombatComponent rules', () => {
    const peer = {
      kind: 'player', view: 7, spawn: 1, name: 'WebScout', isDead: false, pvp: true, crewId: 0, factionId: 0,
    } as const;
    const peaceful = buildWorldMenuItems(peer, { selfPvp: false, canInviteTeam: true, canRecruitCrew: true });
    expect(peaceful.map((i) => [i.action, i.fourcc])).toEqual([
      ['details', 'DPIn'],
      ['tell', 'ChTT'],
      ['trade', 'NoOp'],
      ['recruitMission', 'MTIT'],
      ['recruitCrew', 'CrRc'],
    ]);

    const pvp = buildWorldMenuItems(peer, {
      selfPvp: true, hasRangedWeapon: true, canInviteTeam: true, canRecruitCrew: false,
    });
    expect(pvp.map((i) => i.action)).toEqual(['fire', 'closeCombat', 'details', 'tell', 'trade', 'recruitMission']);

    // Recruit to Faction only when target already has a crew and no faction (0x62633c93..a9)
    const crewed = { ...peer, crewId: 9, factionId: 0 };
    const fac = buildWorldMenuItems(crewed, { canRecruitCrew: true, canRecruitFaction: true });
    expect(fac.map((i) => i.action)).toEqual(['details', 'tell', 'trade', 'recruitFaction']);
  });

  it('builds static vendor, collector, subway car, panel, and door open/close menus', () => {
    expect(buildWorldMenuItems({ kind: 'vendor', mxoId: 1, name: 'Merchant' }).map((i) => [i.action, i.str])).toEqual([
      ['buy', WORLD_MENU_STR.buy],
    ]);
    expect(buildWorldMenuItems({ kind: 'collector', mxoId: 2, name: 'Azuna' }).map((i) => [i.action, i.str])).toEqual([
      ['talk', WORLD_MENU_STR.talk],
    ]);
    expect(buildWorldMenuItems({ kind: 'subway-car', view: 3, spawn: 1, name: 'Subway' }).map((i) => [i.action, i.str])).toEqual([
      ['use', WORLD_MENU_STR.use],
    ]);
    expect(buildWorldMenuItems({ kind: 'panel', mxoId: 4, name: 'Elevator' }).map((i) => [i.action, i.str])).toEqual([
      ['use', WORLD_MENU_STR.use],
    ]);
    expect(buildWorldMenuItems({ kind: 'door', mxoId: 5, name: 'Door', doorOpen: false }).map((i) => [i.action, i.str])).toEqual([
      ['open', WORLD_MENU_STR.open],
    ]);
    expect(buildWorldMenuItems({ kind: 'door', mxoId: 5, name: 'Door', doorOpen: true }).map((i) => [i.action, i.str])).toEqual([
      ['close', WORLD_MENU_STR.close],
    ]);
  });

  it('promotes default action per PickDefaultAction (0x6209a9c0) priority and caps at 15 items', () => {
    const list: WorldMenuItem[] = [
      { action: 'tell', fourcc: 'ChTT', str: WORLD_MENU_STR.tell, fallback: 'Send a /tell', enabled: true },
      { action: 'details', fourcc: 'DPIn', str: WORLD_MENU_STR.details, fallback: 'Details', enabled: true },
      { action: 'closeCombat', fourcc: 'TbFC', str: WORLD_MENU_STR.closeCombat, fallback: 'Close Combat', enabled: true },
      { action: 'fire', fourcc: 'TbFr', str: WORLD_MENU_STR.fire, fallback: 'Fire!', enabled: true },
    ];
    expect(pickDefaultWorldAction(list)).toBe(3); // TbFr beats TbFC beats DPIn
    expect(pickDefaultWorldAction([])).toBe(-1);
    expect(WORLD_MENU_MAX_ITEMS).toBe(15);
  });

  it('sizes Popup_Frame and clamps placement inside viewport bounds', () => {
    const s = worldMenuFrameSize(['Close Combat', 'Fire!']);
    expect(s.w).toBeGreaterThanOrEqual(WORLD_MENU_MIN_WIDTH);
    expect(s.h).toBe(WORLD_MENU_FRAME_PAD + 2 * WORLD_MENU_ROW_HEIGHT);

    const wide = worldMenuFrameSize(['Recruit to Faction']);
    expect(wide.w).toBeGreaterThan(WORLD_MENU_MIN_WIDTH);

    expect(placeWorldMenu({ x: 300, y: 200 }, { w: 140, h: 56 }, { w: 1024, h: 768 })).toEqual({ x: 300, y: 200 });
    expect(placeWorldMenu({ x: 1000, y: 750 }, { w: 140, h: 56 }, { w: 1024, h: 768 })).toEqual({ x: 884, y: 712 });
    expect(placeWorldMenu({ x: -10, y: -5 }, { w: 140, h: 56 }, { w: 1024, h: 768 })).toEqual({ x: 0, y: 0 });
  });
});

const installDir = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
describe.skipIf(!existsSync(`${installDir}/rezmap.ltb`))('real install WORLD_MENU_STR resolution', () => {
  it('resolves every stock world menu stringtable_client ID from the 7.6005 install', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const st = parseSta(await store.read(STA.client));
    const expected: Record<keyof typeof WORLD_MENU_STR, string> = {
      search: 'Search',
      fire: 'Fire!',
      closeCombat: 'Close Combat',
      follow: 'Follow',
      details: 'Details',
      tell: 'Send a /tell',
      trade: 'Trade',
      recruitMission: 'Recruit to Mission',
      recruitCrew: 'Recruit to Crew',
      recruitFaction: 'Recruit to Faction',
      buy: 'Buy',
      talk: 'Talk',
      get: 'Get',
      give: 'Give',
      use: 'Use',
      open: 'Open',
      close: 'Close',
      openObj: 'Open',
      hack: 'Hack',
      take: 'Take',
    };
    for (const [k, want] of Object.entries(expected)) {
      const id = WORLD_MENU_STR[k as keyof typeof WORLD_MENU_STR];
      expect(st.get(id), `${k} (0x${id.toString(16)})`).toBe(want);
    }
  });
});
