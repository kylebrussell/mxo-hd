import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { ITEM_FIELDS, parseFieldTables, readRecordFields } from '../src/ui/install/gob-fields';
import { missionTicketRecord } from '../src/net/items';
import { isTicket } from '../src/ui/items/inventory';

/** One table: Info/GoldenTicketRule (type 16, a 64-byte string) at 0, a u32 at 64; and a record storing `stored` bytes. */
function gob(rule: string, stored: number) {
  const row = (w: W, name: string, type: number, off: number) => w.u32(name.length).str(name).u32(type).u32(off).u32(0);
  const t = new W().u32(1).u16(2);
  row(t, 'Info/GoldenTicketRule', 16, 0); row(t, 'Info/Other', 30, 64);
  const s = new Uint8Array(68); for (let i = 0; i < rule.length; i++) s[i] = rule.charCodeAt(i);
  const storage = s.slice(0, stored);
  const rec = new W().u32(4).str('Test').u32(0).u32(0).u32(0).u32(0).u32(storage.length).u16(0).u16(0).u16(0).u16(0).u32(storage.length).raw(storage).bytes();
  return { tables: parseFieldTables(t.bytes(), ITEM_FIELDS), rec };
}

describe('mission tickets (client.dll 0x621ed550 / 0x625d9920)', () => {
  it('reads GoldenTicketRule as a flag: set on a ticket, unset when empty or not stored', () => {
    const a = gob('GoldenTicketStartMission', 68), b = gob('', 68), c = gob('GoldenTicketStartMission', 10);
    expect(readRecordFields(a.rec, a.tables)['Info/GoldenTicketRule']).toBe(1);
    expect(readRecordFields(b.rec, b.tables)['Info/GoldenTicketRule']).toBe(0);
    expect(readRecordFields(c.rec, c.tables)['Info/GoldenTicketRule']).toBe(1);
    expect(isTicket(readRecordFields(a.rec, a.tables))).toBe(true);
    expect(isTicket(readRecordFields(b.rec, b.tables))).toBe(false);
    expect(isTicket({})).toBe(false);
    const d = gob('GoldenTicketStartMission', 0);
    expect(readRecordFields(d.rec, d.tables)['Info/GoldenTicketRule']).toBe(0);
  });
  it('sends 59 <bag slot u8>', () => {
    expect([...missionTicketRecord(17)]).toEqual([0x59, 17]);
  });
});
