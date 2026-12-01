/**
 * play.html?e2e=compile (and the social e2e's compile step): the Compile window on the stock 60 / 61 path
 * (../../net/compile.ts) against the disposable server (MXO_DEV_COMMANDS=1).
 *  1. Load Write Code (37) and Compile (277) with their prerequisite closures, so 970 and 969 are granted.
 *  2. With no Health Pill 1.0 code in the archive, write one: the Code Analyser's Writer session (80 b9 970) and 81 2e
 *     with the five fragments (retried while the writing roll fails: a refusal keeps them).
 *  3. Open the Compile window (80 b9 969 with the Code Compiler Tool) and check it lists the code.
 *  4. A compile the server refuses: the window sends 60 for its code, but with the archive entry's GOID changed here
 *     first, so the server answers 61 01; the window must show FAILED with "You have failed to Compile %s".
 *  5. Compile the code until one succeeds (the server rolls the skill; each failure also answers 61 01): while it
 *     waits Compile is disabled and the progress runs; on 61 00 the window shows SUCCESS with "%s has been placed
 *     into your Inventory.", a Health Pill 1.0 is in the bag and the code has one charge less.
 * Every check reads the window's own text, the stock strings of the install.
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { SocialMount } from './mount';
import { abilityLoadRecord } from '../../net/game';
import * as E from '../../net/economy';
import { COMPILE_RESULTS, fillName, writerRecord } from '../../net/compile';

export interface CompileE2eOptions { hud: Hud; social: SocialMount; client: ProxyClient; log(s: string): void }

const PILL = 2399, ANALYSER = 531, WRITE_CODE = 970;
const FRAGMENTS = [2435, 2438, 7458, 2472, 2454];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 150): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

export async function compileE2e(o: CompileE2eOptions) {
  const { hud, social, client, log } = o, st = hud.state, m = social.model, c = social.compile, data = hud.core.data;
  const out: Record<string, unknown> = {};
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const bagItems = (goid: number) => [...st.inventory.values()].filter((i) => i.goid === goid && i.slot >= 1 && i.slot <= 96);
  const bagCount = (goid: number) => bagItems(goid).reduce((n, i) => n + i.count, 0);
  const grant = async (goid: number) => {
    const before = bagCount(goid);
    chat(`?additem ${goid}`);
    await until(() => bagCount(goid) > before, `?additem ${goid}`, 8000);
  };
  const isLoaded = (id: number) => [...st.loaded.values()].some((a) => a.id === id);
  const pillCode = () => { c.codes(); return [...m.archive.values()].find((x) => x.goid === PILL); };
  const text = (n: string) => c.win?.view.node(n)?.el.textContent?.trim() ?? '';
  // as the window's text shows it: the colour markup gone (./uia/font.ts BitmapText)
  const plain = (t: string) => t.replace(/\{\/?(c:[0-9a-fA-F]{6}|c|b|i)\}/g, '').trim();
  const str = (id: number) => plain(data.str(id) ?? '');
  try {
    // 1. Abilities (the order the social e2e found: roots trained above the character's level load alone first).
    const loads: unknown[] = [];
    for (const batch of [[2], [37], [1008, 27, 36, 18, 276, 297, 512, 275, 277]]) {
      const rows = batch.filter((id) => !isLoaded(id)).map((id) => st.known.filter((k) => k.id === id).sort((a, b) => b.level - a.level)[0]).filter(Boolean)
        .map((k) => ({ slot: k.slot, id: k.id, level: k.level }));
      if (!rows.length) continue;
      client.rpc(abilityLoadRecord(rows));
      const ok = await until(() => rows.every((x) => isLoaded(x.id)), `abilities ${rows.map((x) => x.id)} loaded`, 6000).catch(() => false);
      loads.push({ ids: rows.map((x) => x.id), ok: !!ok });
      if (!ok) throw new Error(`could not load ${rows.map((x) => x.id)}`);
    }
    out.loads = loads;
    for (const g of [ANALYSER, E.COMPILE.tool]) if (!bagCount(g)) await grant(g);

    // 2. A Health Pill 1.0 code in the archive (the Writer).
    out.codeBefore = pillCode() ?? null;
    if (!pillCode()) {
      const analyser = bagItems(ANALYSER)[0].slot;
      client.rpc(E.toolActivateRecord(WRITE_CODE, analyser, true));
      await sleep(800);
      const tries: number[] = [];
      for (let i = 0; i < 12 && !pillCode(); i++) {
        for (const g of FRAGMENTS) if (!bagCount(g)) await grant(g);
        const rows = FRAGMENTS.map((g) => ({ slot: bagItems(g)[0].slot, goid: g }));
        const mark = m.compileResults.length;
        client.rpc(writerRecord(PILL, analyser, rows));
        const r = await until(() => m.compileResults[mark], 'the Writer answer (81 2f)', 8000);
        tries.push(r.result);
        if (r.result === 0) await until(() => pillCode(), 'the written code in the archive (5e)', 5000);
        else await sleep(300);
      }
      client.rpc(E.toolActivateRecord(WRITE_CODE, analyser, false));
      out.writer = tries;
      await sleep(800);
    }
    const code = pillCode();
    if (!code) throw new Error('no Health Pill 1.0 code in the archive');

    // 3. The Compile window lists it.
    if (!c.activate()) throw new Error('no Code Compiler Tool');
    await until(() => c.isOpen && m.compile.open, 'Compile.uia (80 bc 969/968)', 8000);
    c.render();
    const listed = await until(() => [...(c.win?.view.node('Crafting_Code_Tree')?.el.querySelectorAll('.s8-row, .uia-row') ?? [])].some((e) => e.textContent?.includes(hud.core.named('item', PILL).name)), 'the code in Crafting_Code_Tree', 5000).catch(() => false);
    out.listed = !!listed;
    const name = hud.core.named('item', PILL).name;

    // 4. A refused compile: 61 01 -> FAILED.
    const real = m.archive.get(code.slot)!;
    m.archive.set(code.slot, { ...real, goid: real.goid + 1 });
    c.sel = code.slot;
    const sentRefused = c.compile(code.slot);
    m.archive.set(code.slot, real);
    await until(() => !c.pending, 'the 61 for the refused compile', 8000);
    out.refused = { sent: sentRefused, result: c.shown?.result, announce: text('WC_Result_Announce'), text: text('WC_Result_Text'),
      want: { announce: str(COMPILE_RESULTS[1]!.announce), text: plain(fillName(data.str(COMPILE_RESULTS[1]!.text) ?? '', hud.core.named('item', real.goid + 1).name)) } };

    // 5. Compile until it succeeds.
    const attempts: unknown[] = [];
    let success: Record<string, unknown> | null = null;
    for (let i = 0; i < 8 && !success; i++) {
      const before = { pills: bagCount(PILL), charges: m.archive.get(code.slot)?.charges ?? 0 };
      if (!before.charges) break;
      c.sel = code.slot;
      const sent = c.compile(code.slot);
      if (sent !== 'sent') { attempts.push({ sent }); break; }
      await sleep(600);
      const during = { disabled: !!c.win?.view.node('Crafting_Button_Action')?.el.classList.contains('off') || c.win?.view.node('Crafting_Button_Action')?.el.getAttribute('aria-disabled') === 'true', pending: !!c.pending };
      await until(() => !c.pending, 'the 61', 60000, 250);
      const res = { result: c.shown?.result, announce: text('WC_Result_Announce'), text: text('WC_Result_Text'), during };
      attempts.push(res);
      if (res.result === 0) {
        await until(() => bagCount(PILL) > before.pills, 'the Health Pill 1.0 in the bag', 5000).catch(() => null);
        success = { ...res, pills: [before.pills, bagCount(PILL)], charges: [before.charges, m.archive.get(code.slot)?.charges ?? 0],
          want: { announce: str(COMPILE_RESULTS[0]!.announce), text: plain(fillName(data.str(COMPILE_RESULTS[0]!.text) ?? '', name)) } };
      } else await sleep(500);
    }
    out.attempts = attempts;
    out.success = success;
    c.deactivate();
    const rf = out.refused as { result?: number; announce: string; text: string; want: { announce: string; text: string } };
    const failedOk = rf.result === 1 && rf.announce === rf.want.announce && rf.text === rf.want.text;
    const rollFailures = (attempts as { result?: number; announce?: string }[]).filter((a) => a.result === 1);
    const s = success as { announce: string; text: string; want: { announce: string; text: string }; pills: number[]; charges: number[] } | null;
    const successOk = !!s && s.announce === s.want.announce && s.text === s.want.text && s.pills[1] === s.pills[0] + 1 && s.charges[1] === s.charges[0] - 1;
    out.checks = { listed: out.listed, failedOk, successOk, rollFailuresShowFailed: rollFailures.every((a) => a.announce === rf.want.announce) };
    out.pass = !!out.listed && failedOk && successOk && rollFailures.every((a) => a.announce === rf.want.announce);
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
    try { c.deactivate(); } catch { /* the session may not exist */ }
  }
  log(`compile e2e: ${JSON.stringify(out)}`);
  return out;
}
