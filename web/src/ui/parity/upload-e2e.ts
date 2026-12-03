/**
 * play.html?e2e=parity&steps=upload: PARITY-GAPS #23, the booth's Upload answered in the stock "Upload Status" box
 * (MessageBox.uia, ./upload-status.ts), against a disposable server with dev commands:
 *   1. At the nearest hardline, the booth menu's Upload: whatever the bag held is uploaded (or there was nothing):
 *      an "Upload Status" box opens; OK closes it.
 *   2. Upload again: nothing is left, the server answers 81 18 Status 0x9800000d and the box says "You have no items
 *      to upload.".
 *   3. ?additem a Code Bit (7332), Upload: "Item successfully uploaded!" / "Items successfully uploaded!" and the bit
 *      leaves the bag.
 * Rerunnable on one database: step 1 empties the bag of anything uploadable first.
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { HardlineE2eHooks } from './hardline-e2e';
import type { UploadStatusBox } from './upload-status';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const click = (el: Element | null | undefined, what: string) => { if (!el) throw new Error('no widget ' + what); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };
const CODE_BIT = 7332;

export async function uploadE2e(h: HardlineE2eHooks, box: () => UploadStatusBox | undefined, hud: Hud, client: ProxyClient, chat: (t: string) => void): Promise<Record<string, unknown>> {
  const r: Record<string, unknown> = {};
  const st = hud.state;
  const ui = () => { const u = h.ui(); if (!u) throw new Error('no hardline windows (no HUD)'); return u; };
  const b = () => { const x = box(); if (!x) throw new Error('no Upload Status box (parity layer)'); return x; };
  const bits = () => [...st.inventory.values()].filter((i) => i.goid === CODE_BIT).reduce((n, i) => n + (i.count ?? 1), 0);
  /** Booth menu > Upload; the box it opens, its texts as drawn, then OK. */
  const upload = async (what: string) => {
    if (!(await h.useBooth())) throw new Error('no hardline booth near the nearest hardline');
    await until(() => ui().showing.menu, 'the booth menu (PopupMenu.uia)', 5000);
    const n = b().shown.length, t = performance.now();
    click(ui().menuRow('upload'), 'Upload');
    const e = await until(() => b().shown.length > n && b().shown[n].win?.isOpen && b().shown[n], `the Upload Status box (${what})`, 10000);
    const v = e.win!.view;
    const drawn = { title: v.node('MB_Title')?.el.textContent?.trim(), text: v.node('MB_Text')?.el.textContent?.trim() };
    const record = client.rpcs.find((x) => x.src === 'self' && x.at >= t && x.bytes[0] === 0x81 && x.bytes[1] === 0x18);
    click(v.node('MB_Button_OK')?.el, 'OK');
    await until(() => !e.win!.isOpen, 'the box to close on OK', 3000);
    return { ...drawn, status: '0x' + e.status.toString(16), record: record ? [...record.bytes].map((x) => x.toString(16).padStart(2, '0')).join(' ') : null };
  };
  if (h.phase() !== 'world') throw new Error(`not in a world (${h.phase()})`);
  r.first = await upload('first');
  r.empty = await upload('nothing left');
  const before = bits();
  chat(`?additem ${CODE_BIT}`);
  await until(() => bits() > before, 'the Code Bit from ?additem', 10000);
  const added = bits();
  r.bit = await upload('a Code Bit');
  await until(() => bits() === 0, 'the Code Bit to leave the bag', 8000).catch(() => null);
  r.bagAfter = { before: added, after: bits() };
  const e = r.empty as { title?: string; text?: string }, s = r.bit as { title?: string; text?: string }, f = r.first as { title?: string };
  r.pass = f.title === 'Upload Status' && e.title === 'Upload Status' && e.text === 'You have no items to upload.'
    && s.title === 'Upload Status' && /^Items? successfully uploaded!$/.test(s.text ?? '') && bits() === 0;
  return r;
}
