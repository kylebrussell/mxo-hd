import { describe, expect, it } from 'vitest';
import { containerTakes, giveByDrop, itemDescriptor, npcTakes, putByDrop, type GiveDropHost } from '../src/ui/parity/give-to-npc';
import type { MissionItem } from '../src/net/mission';

const hex = (b: Uint8Array | null) => (b ? [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ') : null);
// Retail's statue for Gagarin: NPC key 01 9a 02 02, item 5e 07 00 f2 04 00 00 01 9a 02 82 01 (docs/MISSIONS.md)
const statue: MissionItem = { slot: 7, goid: 0x4f2, element: 0x01, instance: 0x029a, key: 0x02 };
const gagarinKey = 0x02029a01;

describe('#27 drag-to-give (client.dll 0x621eb080)', () => {
  it('rebuilds the descriptor 5e gave and matches it against the MissionKey', () => {
    expect(itemDescriptor(statue)).toBe(0x82029a01);
    expect(npcTakes(itemDescriptor(statue), gagarinKey)).toBe(true);
    expect(npcTakes(0x02029a01, gagarinKey)).toBe(false); // bit 31 clear: not a mission item
    expect(npcTakes(itemDescriptor(statue), 0x02029a02)).toBe(false);
    expect(npcTakes(undefined, gagarinKey)).toBe(false);
    expect(npcTakes(itemDescriptor(statue), null)).toBe(false);
  });
  const host = (item: MissionItem | undefined, key: number | null) => {
    const sys: string[] = [], sent: Uint8Array[] = [];
    const h: GiveDropHost = {
      missionItem: (s) => (item && s === item.slot ? item : undefined), npcKey: () => key, itemName: () => 'Gagarin Statue',
      str: (id) => ({ 0x60000097: 'You hand over the %s.', 0xb2000014: 'The NPC will not accept your trade request.' } as Record<number, string>)[id],
      sys: (t) => sys.push(t), rpc: (b) => sent.push(b),
    };
    return { h, sys, sent };
  };
  it('prints "You hand over the %s." and sends 66 <slot> <view u16> <spawn> 00', () => {
    const t = host(statue, gagarinKey);
    expect(hex(giveByDrop(7, { view: 0x1234, spawn: 5 }, t.h))).toBe('66 07 34 12 05 00');
    expect(t.sys).toEqual(['You hand over the Gagarin Statue.']);
    expect(t.sent).toHaveLength(1);
  });
  it('refuses with 0xb2000014 and sends nothing for another item or NPC', () => {
    for (const [slot, key] of [[8, gagarinKey], [7, 0x01010101], [7, null]] as const) {
      const t = host(statue, key);
      expect(giveByDrop(slot, { view: 1, spawn: 1 }, t.h)).toBeNull();
      expect(t.sys).toEqual(['The NPC will not accept your trade request.']);
      expect(t.sent).toEqual([]);
    }
    const t = host(statue, gagarinKey);
    expect(giveByDrop(0x6c, { view: 1, spawn: 1 }, t.h)).toBeNull(); // past 0x6b: 0x621eb790 does nothing
    expect(t.sys).toEqual([]);
  });
});

describe('#27 the container drop (0x620a045b -> 81 21)', () => {
  it('matches the container key in all but the low byte (0x625da3c0)', () => {
    expect(containerTakes(itemDescriptor(statue), gagarinKey)).toBe(true);
    expect(containerTakes(itemDescriptor(statue), 0x02029aff)).toBe(true);
    expect(containerTakes(itemDescriptor(statue), 0x02039a01)).toBe(false);
    expect(containerTakes(itemDescriptor(statue), 0)).toBe(false); // no open container
    expect(containerTakes(0x02029a01, gagarinKey)).toBe(false);
  });
  it('sends 81 21 <slot> or nothing', () => {
    const sent: Uint8Array[] = [];
    expect(hex(putByDrop(7, gagarinKey, statue, (b) => sent.push(b)))).toBe('81 21 07');
    expect(putByDrop(7, 0x11111111, statue, (b) => sent.push(b))).toBeNull();
    expect(putByDrop(0x6b, gagarinKey, { ...statue, slot: 0x6b }, (b) => sent.push(b))).toBeNull(); // slot < 0x6b only
    expect(putByDrop(7, gagarinKey, undefined, (b) => sent.push(b))).toBeNull();
    expect(sent).toHaveLength(1);
  });
});
