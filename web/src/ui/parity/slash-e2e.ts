/**
 * play.html?e2e=slash: PARITY-GAPS #26, stock slash commands the web lacked or sent wrong:
 *   dance     /dance1../dance5 send stance 34 11..15 (client.dll 0x622235e0: 0x11 + n - 1); /dance one of them
 *   hardline  /hardline: the Operator's MessageBox "The closest synchronized hardline is <name> in <district>.  I've
 *             created a waypoint for you to follow." (0x02000142) and a waypoint at that hardline's booth
 */
import type { Hud } from '../index';
import { extraWaypoints } from '../uia/missions';

export interface SlashE2eOptions { hud: Hud; log(s: string): void }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) { const v = f(); if (v) return v as T; if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(every); }
}

export async function slashE2e(o: SlashE2eOptions) {
  const { hud, log } = o;
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`slash ${name}: ${JSON.stringify(steps[name])}`);
  };
  const client = (window as any).mxoPlay.client;
  const sent: number[][] = [];
  const orig = client.rpc.bind(client);
  client.rpc = (b: Uint8Array) => { sent.push([...b]); return orig(b); };
  try {
    await step('dance', async () => {
      const got: Record<string, string | null> = {};
      for (const w of ['dance1', 'dance2', 'dance3', 'dance4', 'dance5', 'dance']) {
        const n = sent.length;
        chat('/' + w);
        const r = await until(() => sent.slice(n).find((b) => b[0] === 0x34), `34 for /${w}`, 3000).catch(() => null);
        got[w] = r ? r.map((x) => x.toString(16).padStart(2, '0')).join(' ') : null;
        await sleep(700);
        chat('/stand');
        await sleep(700);
      }
      const want = { dance1: '34 11', dance2: '34 12', dance3: '34 13', dance4: '34 14', dance5: '34 15' } as Record<string, string>;
      const random = got.dance ? /^34 1[1-5]$/.test(got.dance) : false;
      return { pass: Object.entries(want).every(([k, v]) => got[k] === v) && random, got };
    });
    await step('hardline', async () => {
      const p = (window as any).mxoParity;
      const n0 = p?.operatorBoxes ?? 0;
      extraWaypoints.delete('hardline');
      chat('/hardline');
      const box = await until(() => p.operatorBoxes > n0 && p.operatorBox?.isOpen && p.operatorBox, "the Operator's box", 10000);
      const title = box.view.node('MB_Title')?.el.textContent?.trim(), text = box.view.node('MB_Text')?.el.textContent?.trim();
      const wp = extraWaypoints.get('hardline');
      box.view.node('MB_Button_OK')?.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await until(() => !box.isOpen, 'the box to close on OK', 3000);
      const ok = title === 'Operator' && /^The closest synchronized hardline is [^.]+ in [^.]+\.  I've created a waypoint for you to follow\.$/.test(text ?? '') && !!wp;
      return { pass: ok, title, text, waypoint: wp?.pos ?? null };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    client.rpc = orig;
  }
  out.pass = !out.error && Object.keys(steps).length === 2 && Object.values(steps).every((s) => s.pass);
  log(`slash e2e: ${JSON.stringify(out)}`);
  return out;
}
