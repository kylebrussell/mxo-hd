/**
 * play.html?e2e=who: /who (81 52 -> 81 53) prints client.dll's lines (./who-lines.ts): one "<handle>[ <faction>] Level
 * <n> <title>" line per player the server lists, then "Found <n> players.". Runs /who and a filtered /who.
 */
import type { Hud } from '../index';

export interface WhoE2eOptions { hud: Hud; log(s: string): void }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000): Promise<T> {
  const t0 = performance.now();
  for (;;) { const v = f(); if (v) return v as T; if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(150); }
}

export async function whoE2e(o: WhoE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, any> = {};
  const run = async (cmd: string) => {
    const from = st.chat.length;
    hud.core.submitChat(cmd, 'area');
    const found = await until(() => st.chat.slice(from).find((c) => /^Found [\d,]+ players\.$/.test(c.line.text)), `"Found N players." after ${cmd}`);
    const lines = ((t) => t.slice(0, t.indexOf(found) + 1))(st.chat.slice(from)).filter((c) => c.line.kind === 'system').map((c) => c.line.text);
    const players = lines.filter((l) => / Level \d+ /.test(l));
    const n = Number(/^Found ([\d,]+)/.exec(found.line.text)![1].replace(/,/g, ''));
    return { lines, players, count: n, ok: players.length === n && players.every((l) => /^\S+( <[^>]+>)? Level \d+ \S/.test(l)) };
  };
  try {
    const all = await run('/who');
    const self = st.self.name;
    out.all = { ...all, hasSelf: all.players.some((l) => l.startsWith(self + ' ')) };
    const filtered = await run('/who WebW');
    out.filtered = { ...filtered, onlyWatcher: filtered.players.length > 0 && filtered.players.every((l) => /^webw/i.test(l)) };
    out.pass = all.ok && out.all.hasSelf && filtered.ok && out.filtered.onlyWatcher;
  } catch (e) { out.pass = false; out.error = (e as Error).message; }
  log(`who e2e: ${JSON.stringify(out)}`);
  return out;
}
