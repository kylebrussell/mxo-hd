/**
 * play.html?e2e=parity&steps=simulacra: the stock Simulacra window (docs/PARITY-GAPS.md #16, ./simulacra.ts) against a
 * dev simulacrum (`?pet summon 616`, a Logic Daemon's Nuker):
 *   1. 81 76 opens Simulacra.uia: the name, the level, the health bar, the server's command and stance lit.
 *   2. Passive (81 7c fe 05 02), Stay (81 7a fe 00), Follow (81 7a fe 03), Defensive (81 7c fe 05 00): each lit, and
 *      the server's 81 78 agrees.
 *   3. The nearest NPC the server lets it fight selected, Attack (81 7b fe 02 <view> <spawn>): the server's 81 78 says
 *      Attack.
 *   4. Deactivate (81 7a fe 01): 81 77, the window closes. A leftover simulacrum is deactivated first, so reruns start clean.
 */
import type { Hud } from '../index';
import type { ProxyClient } from '../../net/client';
import type { ParityMount } from './mount';
import { COMMAND, STANCE } from './simulacra';
import { clickWidget } from './e2e';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

export async function simulacraE2e(parity: () => ParityMount, hud: Hud, client: ProxyClient, chat: (t: string) => void) {
  const P = parity(), m = P.sim, st = hud.state;
  const out: string[] = [];
  const rpc0 = client.rpc;
  client.rpc = (b: Uint8Array | string) => { if (typeof b !== 'string' && (b[0] === 0x81 && b[1] >= 0x7a && b[1] <= 0x7c)) out.push(hex(b)); return rpc0.call(client, b); };
  const r: Record<string, any> = {};
  const node = (n: string) => P.simWin.win?.view.node(n)?.el as HTMLElement | undefined;
  const lit = (n: string) => !!node(n)?.classList.contains('on');
  const press = async (n: string, check: () => boolean, what: string, ms = 8000) => {
    const mark = out.length;
    clickWidget(node(n), n);
    const litNow = lit(n);
    await until(check, what, ms);
    await sleep(150);
    return { sent: out.slice(mark), litNow, lit: lit(n) };
  };
  try {
    if (m.sim) { m.order(COMMAND.deactivate); await until(() => !m.sim, 'a leftover simulacrum gone (81 77)', 8000); }
    chat('?pet summon 616');
    await until(() => m.sim && P.simWin.isOpen, 'Simulacra.uia on 81 76', 10000);
    await sleep(300);
    const s = m.sim!;
    r.open = { id: s.id, name: node('Simulacra_Label_Name')?.textContent?.trim(), level: node('Simulacra_StaticText_Level')?.textContent?.trim(), sLevel: s.level,
      health: [s.health, s.maxHealth], healthTip: node('Simulacra_Progress_Health')?.title, command: s.command, stance: s.stance,
      litCommand: ['Simulacra_Button_Stay', 'Simulacra_Button_Attack', 'Simulacra_Button_Follow'].filter(lit), litStance: ['Simulacra_Button_Defensive', 'Simulacra_Button_Aggressive', 'Simulacra_Button_Passive'].filter(lit) };
    r.passive = await press('Simulacra_Button_Passive', () => m.sim?.stance === STANCE.passive && !m.pending.stance, 'Passive (81 78)');
    r.stay = await press('Simulacra_Button_Stay', () => m.sim?.command === COMMAND.stay && m.pending.command === undefined, 'Stay (81 78)');
    r.follow = await press('Simulacra_Button_Follow', () => m.sim?.command === COMMAND.follow && m.pending.command === undefined, 'Follow (81 78)');
    r.defensive = await press('Simulacra_Button_Defensive', () => m.sim?.stance === STANCE.defensive && m.pending.stance === undefined, 'Defensive (81 78)');
    // Attack: the nearest NPCs within the leash (60 m) in turn until the server takes one (a friendly one is refused).
    // `?pet dummy` would leave an NPC without a model behind, which the base e2e's avatar check then fails on reruns.
    const me = st.self.pos ?? [0, 0, 0];
    const near = [...st.entities.values()].filter((e) => e.kind !== 'player' && e.pos && e.name && !/Simulacrum/.test(e.name))
      .map((e) => ({ e, d: Math.hypot(e.pos![0] - me[0], e.pos![2] - me[2]) })).filter((x) => x.d < 5500).sort((a, b) => a.d - b.d).slice(0, 6);
    const tries: string[] = [];
    for (const { e, d } of near) {
      hud.send.target(e.view);
      await until(() => st.target === e.view, 'the NPC selected', 3000).catch(() => null);
      const res = await press('Simulacra_Button_Attack', () => m.sim?.command === COMMAND.attack && m.pending.command === undefined, 'Attack (81 78)', 3000).catch(() => null);
      tries.push(`${e.name} ${Math.round(d / 100)} m: ${res ? 'taken' : 'refused'}`);
      if (res) { r.attack = { target: { name: e.name, view: e.view, spawn: e.spawn }, ...res }; break; }
      m.pending = {};
    }
    hud.send.target(null);
    if (!r.attack) throw new Error(`no NPC near was taken for Attack: ${JSON.stringify(tries)}`);
    r.attack.tries = tries;
    // Deactivate: 81 77, the window closes.
    const mark = out.length;
    clickWidget(node('Simulacra_Button_Deactivate'), 'Deactivate');
    await until(() => !m.sim && !P.simWin.isOpen, 'the simulacrum gone and the window closed (81 77)', 8000);
    r.deactivate = { sent: out.slice(mark), closed: !P.simWin.isOpen };
  } finally {
    client.rpc = rpc0;
    if (m.sim) m.order(COMMAND.deactivate);
  }
  const a = r.attack.target;
  const pass = !!r.open.name && /Simulacrum/.test(r.open.name) && r.open.level === String(r.open.sLevel) && r.open.litStance.length === 1 && r.open.litCommand.length <= 1
    && r.passive.sent.includes('81 7c fe 05 02') && r.passive.litNow && r.passive.lit
    && r.stay.sent.includes('81 7a fe 00') && r.stay.lit && r.follow.sent.includes('81 7a fe 03') && r.follow.lit
    && r.defensive.sent.includes('81 7c fe 05 00') && r.defensive.lit
    && r.attack.sent.includes(`81 7b fe 02 ${hex(new Uint8Array([a.view & 255, a.view >> 8, a.spawn & 255, a.spawn >> 8]))}`) && r.attack.lit
    && r.deactivate.sent.includes('81 7a fe 01') && r.deactivate.closed;
  return { pass, ...r };
}
