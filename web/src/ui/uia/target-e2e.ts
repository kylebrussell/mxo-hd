/**
 * play.html?e2e=target: the target window's rank chevrons (src/ui/uia/target-rank.ts) against the disposable server's
 * world NPCs (MXO_MOBS=world spawns them with their captured NPCRank: 1 boss, 2 tough, 3 weakling). For each rank among
 * the NPCs in view, target one of them and require the stock count: three chevrons for a boss, two for tough, one
 * for a weakling; and none for a player.
 */
import type { Hud } from '../index';
import { CHEVRONS } from './target-rank';
import { hexAttrUint } from '../../net/attrs';

export interface TargetE2eOptions { hud: Hud; log(s: string): void }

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

/** The chevrons the target window shows now, in layout order ('1' shown, '0' not). */
function shown(): string {
  return CHEVRONS.map((n) => {
    const el = document.querySelector<HTMLElement>(`[data-name="${n}"]`);
    return el && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ? '1' : '0';
  }).join('');
}

export async function targetE2e(o: TargetE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const rankOf = (attrs: Record<string, string>) => hexAttrUint(attrs.NPCRank) ?? 0;
  const want: Record<number, string> = { 1: '111', 2: '110', 3: '100' };
  const npcs = await until(() => { const l = [...st.entities.values()].filter((e) => e.kind === 'npc' && rankOf(e.attrs)); return l.length > 0 ? l : null; }, 'NPCs with an NPCRank in view', 20000, 250);
  const steps: Record<string, unknown>[] = [];
  for (const rank of [1, 2, 3]) {
    const npc = npcs.find((e) => rankOf(e.attrs) === rank);
    if (!npc) { steps.push({ rank, skipped: 'none in view' }); continue; }
    hud.send.target(npc.view);
    await until(() => st.target === npc.view, `${npc.name} targeted`);
    await sleep(400);
    const got = shown();
    steps.push({ rank, name: npc.name, chevrons: got, pass: got === want[rank] });
  }
  const player = [...st.entities.values()].find((e) => e.kind === 'player');
  if (player) {
    hud.send.target(player.view);
    await until(() => st.target === player.view, `${player.name} targeted`).catch(() => undefined);
    await sleep(400);
    const got = shown();
    steps.push({ player: player.name, chevrons: got, pass: got === '000' });
  }
  const checked = steps.filter((s) => 'pass' in s);
  const out = { steps, pass: checked.length > 0 && checked.every((s) => s.pass) };
  log(`target e2e: ${JSON.stringify(out)}`);
  return out;
}
