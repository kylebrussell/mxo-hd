import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { NodeFS } from '../tools/nodefs';
import { AssetStore } from '../src/assets';
import { parseSta, STA } from '../src/ui/install/sta';
import { parseUia } from '../src/formats/uia';
import { Gob, GOB_PACK } from '../src/ui/install/gob';
import { AbilityFields } from '../src/ui/install/gob-fields';
import { EQUIP } from '../src/net/items';
import {
  formatAbilityDetailsLines,
  formatItemDetailsLines,
  INFO_PANEL_FALLBACK,
  INFO_PANEL_LAYOUT,
  INFO_PANEL_STR,
} from '../src/ui/items/info-panel';
import {
  buildDetailsOnlyMenu,
  buildInventoryMenuItems,
  canActivateItem,
  ITEM_MENU_STR,
} from '../src/ui/items/item-menu';

const INSTALL = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const hasInstall = fs.existsSync(`${INSTALL}/rezmap.ltb`);

const mockDeps = {
  str: (id: number) => {
    const k = (Object.keys(INFO_PANEL_STR) as (keyof typeof INFO_PANEL_STR)[]).find((x) => INFO_PANEL_STR[x] === id);
    return k ? INFO_PANEL_FALLBACK[k] : undefined;
  },
  abilityName: (id: number) => `Ability#${id}`,
};

describe('stock inventory & abilities right-click PopupMenu.uia (client.dll 0x620c0306 / 0x6205a8c0)', () => {
  it('builds bag slot actions in client.dll order without Split for single items', () => {
    const items = buildInventoryMenuItems(1, { goid: 47260, count: 1 }, { vendorOpen: false });
    expect(items.map((x) => [x.action, x.fourcc])).toEqual([
      ['details', 'InfO'],
      ['recycle', 'InvR'],
    ]);
  });

  it('prepends Split Quantity... (Insq) on stackable bag items (count > 1)', () => {
    const items = buildInventoryMenuItems(3, { goid: 7332, count: 5 });
    expect(items.map((x) => [x.action, x.fourcc])).toEqual([
      ['split', 'Insq'],
      ['details', 'InfO'],
      ['recycle', 'InvR'],
    ]);
  });

  it('adds Appraise (MApr) and Sell (MSel) when Vendor.uia is open (0x620c0572)', () => {
    const items = buildInventoryMenuItems(2, { goid: 7332, count: 2 }, { vendorOpen: true });
    expect(items.map((x) => [x.action, x.fourcc])).toEqual([
      ['split', 'Insq'],
      ['details', 'InfO'],
      ['recycle', 'InvR'],
      ['appraise', 'MApr'],
      ['sell', 'MSel'],
    ]);
  });

  it('omits Recycle in Loading Area and handles ActivatedAbilityRequiresEquip (0x625da0d0 / 0x625da150)', () => {
    const bagTool = buildInventoryMenuItems(
      4,
      { goid: 1271, count: 1 },
      { inLoadingArea: true, fields: { 'Tool/ActivatedAbility': 0x800f2400, 'Tool/ActivatedAbilityRequiresEquip': 0 } },
    );
    expect(bagTool.map((x) => x.action)).toEqual(['details', 'activate']);

    const reqEquipInBag = buildInventoryMenuItems(
      4,
      { goid: 9999, count: 1 },
      { fields: { 'Tool/ActivatedAbility': 0x800f2400, 'Tool/ActivatedAbilityRequiresEquip': 1 } },
    );
    expect(reqEquipInBag.map((x) => x.action)).toEqual(['details', 'recycle']);

    expect(canActivateItem({ goid: 39412 }, undefined, false)).toBe(true); // known pill
    expect(canActivateItem({ goid: 9999 }, { 'Tool/ActivatedAbility': 0x800f2400, 'Tool/ActivatedAbilityRequiresEquip': 1 }, true)).toBe(true);
  });

  it('builds worn paper-doll slot actions (Unequip -> Details -> optional Activate Item, 0x620c079c)', () => {
    const coat = buildInventoryMenuItems(EQUIP.coat, { goid: 47260, count: 1 }, { vendorOpen: true });
    expect(coat.map((x) => [x.action, x.fourcc])).toEqual([
      ['unequip', 'IUEq'],
      ['details', 'InfO'],
    ]);

    const tool = buildInventoryMenuItems(
      EQUIP.hack,
      { goid: 1271, count: 1 },
      { fields: { 'Tool/ActivatedAbility': 0x800f2400, 'Tool/ActivatedAbilityRequiresEquip': 1 } },
    );
    expect(tool.map((x) => [x.action, x.fourcc])).toEqual([
      ['unequip', 'IUEq'],
      ['details', 'InfO'],
      ['activate', 'IUse'],
    ]);
  });

  it('builds Details-only menu for Abilities, Loot, and Vendor stock', () => {
    expect(buildDetailsOnlyMenu().map((x) => [x.action, x.fourcc, x.stringId])).toEqual([
      ['details', 'InfO', ITEM_MENU_STR.details],
    ]);
  });
});

describe('InfoPanel.uia Info_MouseOver formatters (client.dll 0x621eea70)', () => {
  it('formats BaseDamage ± DeltaDamage, Armor Piercing, Range, trade flags, value, and prerequisites', () => {
    const reqAbilityDescriptor = (0x80000000 | (57 << 10)) >>> 0;
    const lines = formatItemDetailsLines(
      {
        'Tool/Charges': 12,
        'Tool/BaseDamage': 20,
        'Tool/DeltaDamage': 5,
        'Tool/IsArmorPiercing': 1,
        'Tool/Range': 15,
        'InvItem/NonTradeable': 1,
        'InvItem/CantBeRepaired': 1,
        'InvItem/Complexity': 4,
        'InvItem/VendorPrice': 1500,
        'AblReq/ReqCharLevel': 10,
        'AblReq/ReqAbilityID': reqAbilityDescriptor,
        'AblReq/ReqAbilityLevel': 3,
      },
      mockDeps,
      { count: 2 },
    );
    expect(lines).toEqual([
      'Charges 12',
      '{c:DDE205}Base Damage: {/c}15 - 25 pts',
      'Armor Piercing',
      '{c:DDE205}Range: {/c}15m',
      '{c:DDE205}May Not Be Given to Other Players{/c}',
      '{c:DDE205}Non-repairable{/c}',
      '{c:DDE205}Complexity: {/c}4',
      '{c:DDE205}Value: {/c}1,500 Information',
      '{c:DDE205}Quantity: {/c}2',
      '{c:DDE205}Requires:{/c}',
      'Min character level at 10',
      'Ability#57 (3)',
    ]);
  });

  it('formats single BaseDamage when DeltaDamage is 0 and ability stats with Reuse Time', () => {
    const single = formatItemDetailsLines({ 'Tool/BaseDamage': 18 }, mockDeps);
    expect(single).toEqual(['{c:DDE205}Base Damage: {/c}18 pts']);

    const ab = formatAbilityDetailsLines(
      {
        'Ability/InventoryMemCost': 4,
        'Ability/AbilityInnerStrengthCost': 25,
        'Ability/RecastTime': 12.5,
        'Ability/AbilityLevelCap': 50,
        'AblReq/ReqCharLevel': 5,
      },
      mockDeps,
    );
    expect(ab).toEqual([
      '{c:DDE205}Memory Cost: {/c}4 MB',
      '{c:DDE205}Inner Strength: {/c}25',
      '{c:DDE205}Reuse Time: {/c}12.5 secs',
      '{c:DDE205}Max Level: {/c}50',
      '{c:DDE205}Requires:{/c}',
      'Min character level at 5',
    ]);
  });
});

describe.skipIf(!hasInstall)('real 7.6005 install verification (InfoPanel.uia, stringtable_client, gameobjects.gob)', () => {
  it('verifies InfoPanel.uia widgets, every INFO_PANEL_STR / ITEM_MENU_STR ID, and GOB item fields', async () => {
    const store = await AssetStore.open(new NodeFS(INSTALL));
    const sta = parseSta(await store.read(STA.client));

    for (const [k, id] of Object.entries(INFO_PANEL_STR)) {
      const s = sta.get(id);
      expect(s, `INFO_PANEL_STR.${k} (0x${id.toString(16)})`).toBeTruthy();
    }
    for (const [k, id] of Object.entries(ITEM_MENU_STR)) {
      const s = sta.get(id);
      expect(s, `ITEM_MENU_STR.${k} (0x${id.toString(16)})`).toBeTruthy();
    }

    const uia = parseUia(await store.read(INFO_PANEL_LAYOUT.rid));
    const names = new Set<string>();
    const walk = (w: { name: string; children?: any[] }) => {
      names.add(w.name);
      for (const c of w.children ?? []) walk(c);
    };
    for (const r of uia.roots) walk(r);
    for (const req of [
      'CUIWindow-frame', 'Info_Header', 'CUIButton-0', 'Info_IconPlaceholder',
      'Info_NameData', 'Info_MoreInfo', 'Info_AbilityLevel', 'Info_StatsHeader',
      'Info_MouseOver', 'Purity', 'Stability', 'MT_Stability', 'MT_Purity0', 'MT_Purity1', 'MT_Purity2',
    ]) {
      expect(names.has(req), `InfoPanel.uia missing widget ${req}`).toBe(true);
    }

    const src = await store.fs.open(GOB_PACK);
    const gob = await Gob.open(src);
    const reader = new AbilityFields(src, gob);
    const compiler = await reader.ofGoid(1271); // Code Compiler Tool
    expect(compiler['Tool/Range']).toBe(6);
    expect(compiler['InvItem/Complexity']).toBe(5);
    expect(compiler['Tool/ActivatedAbility'] ?? compiler['InvItem/ActivatedAbility'] ?? 0).toBeGreaterThan(0);
  });
});
