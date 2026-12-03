/**
 * play.html?e2e=autoignore: the stock /autoignore (./autoignore.ts) with WebScout in an iframe beside us.
 *   list    /autoignore -> the header line and six "<kind> (Allow)" lines
 *   trade   /autoignore trade -> "trade (Ignore)"; WebScout's trade request (81 82) is cancelled at once (81 85 03):
 *           no trade window here, WebScout's trade ends
 *   duel    /autoignore duel; WebScout's /duel (51) is declined (52) without our challenge box
 *   emote   /autoignore emote; WebScout's /hug (31) is refused (32) without our question
 *   team    /autoignore joinmission; WebScout's /invite (80 8f) is declined (6f 03) with no line and no invite
 *   none    /autoignore none -> "none (Allow)", and every kind allowed again
 */
import type { Hud } from '../index';

export interface AutoIgnoreE2eOptions { hud: Hud; log(s: string): void; peerUrl: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 150): Promise<T> {
  const t0 = performance.now();
  for (;;) { const v = f(); if (v) return v as T; if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(every); }
}

export async function autoIgnoreE2e(o: AutoIgnoreE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const social = (window as any).mxoSocial;
  const m = social?.model;
  const cmd = async (text: string, lines: number) => {
    const from = st.chat.length;
    hud.core.submitChat(text, 'area');
    await until(() => st.chat.length >= from + lines, `${lines} line(s) after ${text}`, 4000);
    return st.chat.slice(from, from + lines).map((c) => c.line.text);
  };
  const declined = (kind: string, from: number) => until(() => m.autoDeclined.slice(from).find((d: any) => d.kind === kind), `/autoignore ${kind} to answer WebScout`, 10000);
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`autoignore ${name}: ${JSON.stringify(steps[name])}`);
  };
  let frame: HTMLIFrameElement | null = null;
  try {
    if (!m) throw new Error('no social layer');
    frame = document.createElement('iframe');
    Object.assign(frame.style, { position: 'fixed', right: '8px', bottom: '8px', width: '480px', height: '300px', zIndex: '50', border: '1px solid #3f3', background: '#000' });
    frame.src = o.peerUrl;
    document.body.append(frame);
    const win = await until(() => (frame!.contentWindow as any)?.mxoSocial && (frame!.contentWindow as any).mxoHud?.state.self.name === 'WebScout' && (frame!.contentWindow as any), 'WebScout in world with its social layer', 120000, 500);
    const P = { hud: win.mxoHud as Hud, social: win.mxoSocial };
    const feet = (window as any).mxoPlay?.state?.net?.feet as number[] | undefined;
    if (feet) await win.mxoPlay.walkTo(feet[0] + 120, feet[2] + 60).catch(() => null);
    const me = await until(() => [...P.hud.state.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebRunner'), 'WebScout to see WebRunner', 20000);
    P.hud.send.target(me.view);
    await sleep(300);

    await step('list', async () => {
      hud.core.submitChat('/autoignore none', 'area');
      await sleep(300);
      const lines = await cmd('/autoignore', 7);
      return { pass: /supports the following commands/.test(lines[0]) && lines.slice(1).every((l) => / \(Allow\)$/.test(l)) && lines.length === 7, lines };
    });
    await step('trade', async () => {
      const lines = await cmd('/autoignore trade', 1);
      const d0 = m.autoDeclined.length;
      if (!P.social.startTrade()) throw new Error('WebScout could not request a trade');
      const d = await declined('trade', d0);
      const peerEnded = await until(() => !P.social.model.trade || P.social.model.trade.status !== 'open', "WebScout's trade to end", 10000).then(() => true, () => false);
      return { pass: lines[0] === 'trade (Ignore)' && !m.trade && peerEnded, lines, declined: d, peerTrade: P.social.model.trade?.status ?? null };
    });
    await step('duel', async () => {
      const lines = await cmd('/autoignore duel', 1);
      const d0 = m.autoDeclined.length, boxes = social.duelDialogs.length;
      P.hud.core.submitChat('/duel', 'area');
      const d = await declined('duel', d0);
      await sleep(500);
      return { pass: lines[0] === 'duel (Ignore)' && social.duelDialogs.length === boxes, lines, declined: d };
    });
    await step('emote', async () => {
      const lines = await cmd('/autoignore emote', 1);
      const d0 = m.autoDeclined.length, asked = m.emoteRequests.length;
      P.hud.core.submitChat('/hug', 'area');
      const d = await declined('emote', d0);
      return { pass: lines[0] === 'emote (Ignore)' && m.emoteRequests.length === asked, lines, declined: d };
    });
    await step('team', async () => {
      const lines = await cmd('/autoignore joinmission', 1);
      const invites = st.invites.length, chat0 = st.chat.length;
      const client = hud.core.client, rpcOf = client.rpc, sent: string[] = [];
      client.rpc = function (this: typeof client, bytes: Uint8Array | string) {
        sent.push(typeof bytes === 'string' ? bytes.slice(0, 4) : [...bytes.slice(0, 2)].map((x) => x.toString(16).padStart(2, '0')).join(''));
        return rpcOf.call(this, bytes);
      } as typeof client.rpc;
      try {
        P.hud.core.submitChat('/invite WebRunner', 'area');
        await until(() => sent.includes('6f03'), 'our decline (6f 03)', 10000);
        await sleep(500);
      } finally { client.rpc = rpcOf; }
      const shown = st.chat.slice(chat0).some((c) => /invites you/.test(c.line.text));
      return { pass: lines[0] === 'joinmission (Ignore)' && st.invites.length === invites && !shown, lines };
    });
    await step('none', async () => {
      const lines = await cmd('/autoignore none', 1);
      const list = await cmd('/autoignore', 7);
      return { pass: lines[0] === 'none (Allow)' && list.slice(1).every((l) => / \(Allow\)$/.test(l)), lines, list };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    hud.core.submitChat('/autoignore none', 'area');
    const w = frame?.contentWindow as any;
    await Promise.race([w?.mxoPlay?.actions?.logout?.(), sleep(30000)]).catch(() => null);
    frame?.remove();
  }
  out.pass = !out.error && Object.keys(steps).length === 6 && Object.values(steps).every((s) => s.pass);
  log(`autoignore e2e: ${JSON.stringify(out)}`);
  return out;
}
