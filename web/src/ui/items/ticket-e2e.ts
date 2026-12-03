/**
 * play.html?e2e=ticket: PARITY-GAPS #27, a mission ticket used from the bag. Double-clicking the Merovingian ticket
 * 48125 (Hothouse; `Info/GoldenTicketRule` "GoldenTicketStartMission") sends `59 <bag slot>` as client.dll 0x621ed550
 * does, not an equip (63) or a use (80 c6); the server answers (hds MissionTickets: the mission, or why not, such as
 * "This mission ticket requires level 30.").
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import { currentItems } from './index';
import { isBag } from '../../net/items';

const TICKET = 48125;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 8000): Promise<T> {
  const end = performance.now() + ms;
  while (performance.now() < end) { const v = fn(); if (v) return v; await sleep(60); }
  throw new Error('timed out waiting for ' + what);
}

export async function ticketE2e(o: { hud: Hud; client: ProxyClient; log(s: string): void }): Promise<Record<string, unknown>> {
  const { hud, client, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  const sent: number[][] = [];
  const orig = client.rpc.bind(client);
  try {
    const items = await until(() => (currentItems?.inventory ? currentItems : null), 'the inventory window', 15000);
    const inv = items.inventory!;
    const find = () => [...st.inventory.values()].find((i) => isBag(i.slot) && i.goid === TICKET);
    if (!find()) { client.chat(`?additem ${TICKET}`); await until(find, `ticket ${TICKET} in the bag`, 8000); }
    const t = find()!;
    items.toggle('inventory', true);
    inv.bag(Math.floor((t.slot - 1) / 16));
    const cell = await until(() => inv.view.el.querySelector<HTMLElement>(`.uia-cell[data-slot="${t.slot}"]`), `bag cell ${t.slot}`, 4000);
    const chat0 = st.chat.length;
    client.rpc = (b: Uint8Array) => { sent.push([...b]); return orig(b); };
    cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    const rec = await until(() => sent.find((b) => b[0] === 0x59 || b[0] === 0x63 || (b[0] === 0x80 && b[1] === 0xc6)), 'a record for the double-click', 5000).catch(() => null);
    const reply = await until(() => st.chat.slice(chat0).find((c) => /mission ticket|mission/i.test(c.line.text)), 'the server answer', 5000).catch(() => null);
    out.slot = t.slot;
    out.record = rec ? rec.map((x) => x.toString(16).padStart(2, '0')).join(' ') : null;
    out.reply = reply?.line.text ?? null;
    out.others = sent.filter((b) => b !== rec).map((b) => b.slice(0, 3).map((x) => x.toString(16)).join(' '));
    out.pass = !!rec && rec.length === 2 && rec[0] === 0x59 && rec[1] === (t.slot & 0xff) && !!reply
      && !sent.some((b) => b[0] === 0x63 || (b[0] === 0x80 && b[1] === 0xc6));
    items.toggle('inventory', false);
  } catch (e) {
    out.error = (e as Error).message;
    out.pass = false;
  } finally {
    client.rpc = orig;
  }
  log(`ticket e2e: ${JSON.stringify(out)}`);
  return out;
}
