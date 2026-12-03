/**
 * play.html?e2e=invites: invitations asked in the stock MessageBox (./invite-boxes.ts), with WebScout in an iframe.
 *   team-no   WebScout invites us to a team (80 8f): our box "Mission Team" / "WebScout has invited you to join <team>.
 *             Do you accept?", no chat line and no chat popup; No declines (6f 03): WebScout has no team member
 *             WebScout's own line is "Mission Team invitation sent." (0xaa000020)
 *   team-yes  invited again, Yes: a two-member team on both; we leave
 *   team-wait we invite WebScout; again before the answer: "You need to wait %I seconds before inviting WebScout again."
 *             and no second box (0x62215a90, 0x02000091); WebScout's No (6f 03) clears it and the next invitation goes out
 *   crew-no   WebScout founds a crew with us (80 84 -> 80 88): our box "Crew" / "... Do you accept?\r\nWARNING: This will
 *             reduce your reputation in all organizations except <org> below zero!"; No declines (6f 02)
 */
import type { Hud } from '../index';

export interface InviteBoxesE2eOptions { hud: Hud; log(s: string): void; peerUrl: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 150): Promise<T> {
  const t0 = performance.now();
  for (;;) { const v = f(); if (v) return v as T; if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(every); }
}

export async function inviteBoxesE2e(o: InviteBoxesE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const social = (window as any).mxoSocial;
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`invites ${name}: ${JSON.stringify(steps[name])}`);
  };
  const press = (w: any, name: 'MB_Button_Yes' | 'MB_Button_No') => {
    const el = w?.view.node(name)?.el as HTMLElement | undefined;
    if (!el) throw new Error('no ' + name);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  };
  const newBox = (n0: number, kind: string) => until(() => social.invites.asked.slice(n0).find((a: any) => a.kind === kind && a.win?.isOpen), `our ${kind} invitation box`, 12000);
  const noInviteLine = (from: number) => !st.chat.slice(from).some((c) => /invites you/.test(c.line.text));
  const popupHidden = () => document.querySelector('[data-name="Chat_Popup_BG"]')?.classList.contains('uia-hidden') !== false
    || !(document.querySelector('[data-name="Chat_Popup_Text"]')?.textContent ?? '').includes('invites you');
  let frame: HTMLIFrameElement | null = null;
  try {
    if (!social?.invites) throw new Error('no social layer');
    frame = document.createElement('iframe');
    Object.assign(frame.style, { position: 'fixed', right: '8px', bottom: '8px', width: '480px', height: '300px', zIndex: '50', border: '1px solid #3f3', background: '#000' });
    frame.src = o.peerUrl;
    document.body.append(frame);
    const win = await until(() => (frame!.contentWindow as any)?.mxoSocial && (frame!.contentWindow as any).mxoHud?.state.self.name === 'WebScout' && (frame!.contentWindow as any), 'WebScout in world with its social layer', 120000, 500);
    const P = { hud: win.mxoHud as Hud, social: win.mxoSocial };
    if (st.team) { social.team.leave(); await until(() => !st.team, 'out of a leftover team', 8000).catch(() => null); }

    await step('team-no', async () => {
      const n0 = social.invites.asked.length, c0 = st.chat.length, p0 = P.hud.state.chat.length;
      P.social.team.invite('WebRunner');
      const box = await newBox(n0, 'team');
      const shownOk = noInviteLine(c0) && popupHidden();
      // WebScout's side: client.dll's line for the sent invitation (0xaa000020)
      const sent = !!(await until(() => P.hud.state.chat.slice(p0).find((c) => c.line.text === 'Mission Team invitation sent.'), "WebScout's 'Mission Team invitation sent.'", 4000).catch(() => null));
      press(box.win, 'MB_Button_No');
      await until(() => !st.invites.length, 'the invitation answered (6f 03)', 8000);
      await sleep(1000);
      const ok = box.title === 'Mission Team' && /^WebScout has invited you to join .*\.  Do you accept\?$/.test(box.text);
      return { pass: ok && shownOk && sent && !st.team, title: box.title, text: box.text, noLineNoPopup: shownOk, sent };
    });
    await step('team-yes', async () => {
      await sleep(1500);
      const n0 = social.invites.asked.length;
      P.social.team.invite('WebRunner');
      const box = await newBox(n0, 'team');
      press(box.win, 'MB_Button_Yes');
      await until(() => st.team && st.team.members.size === 2 && P.hud.state.team && P.hud.state.team.members.size === 2, 'a two-member team on both', 10000);
      social.team.leave();
      await until(() => !st.team, 'we left the team', 8000).catch(() => null);
      if (P.hud.state.team) P.social.team.leave();
      return { pass: true };
    });
    await step('team-wait', async () => {
      // [parity] #34 client.dll 0x62215a90: a second invitation before the answer waits (0x02000091); the answer clears it
      await sleep(1500);
      const pn0 = P.social.invites.asked.length, c0 = st.chat.length;
      hud.send.invite('WebScout');
      const theirs = await until(() => P.social.invites.asked.slice(pn0).find((a: any) => a.kind === 'team' && a.win?.isOpen), "WebScout's team invitation box", 12000);
      hud.send.invite('WebScout');
      await sleep(400);
      const lines = st.chat.slice(c0).map((c) => c.line.text);
      const wait = lines.find((t) => /^You need to wait \d+ seconds before inviting WebScout again\.$/.test(t)) ?? null;
      const oneBox = P.social.invites.asked.slice(pn0).filter((a: any) => a.kind === 'team').length === 1;
      press(theirs.win, 'MB_Button_No');
      await until(() => !P.hud.state.invites.length && !P.social.invites.asked.slice(pn0).some((a: any) => a.win?.isOpen), "WebScout's answer (6f 03)", 8000);
      await sleep(1000);
      const c1 = st.chat.length, pn1 = P.social.invites.asked.length;
      hud.send.invite('WebScout');
      const again = await until(() => P.social.invites.asked.slice(pn1).find((a: any) => a.kind === 'team' && a.win?.isOpen), 'a new box after the answer', 12000).catch(() => null);
      const sentAgain = st.chat.slice(c1).some((c) => c.line.text === 'Mission Team invitation sent.');
      if (again) press(again.win, 'MB_Button_No');
      await sleep(1000);
      if (st.team) { social.team.leave(); await until(() => !st.team, 'out of the team', 8000).catch(() => null); }
      return { pass: !!wait && oneBox && !!again && sentAgain, wait, oneBox, again: !!again, sentAgain, lines };
    });
    await step('crew-no', async () => {
      const n0 = social.invites.asked.length, c0 = st.chat.length;
      await P.social.crew.toggle(true);
      P.social.crew.found(`Inv${Date.now().toString(36)}`.slice(0, 20), 'WebRunner');
      const box = await newBox(n0, 'crew');
      const lineOk = noInviteLine(c0);
      press(box.win, 'MB_Button_No');
      await until(() => !social.model.invites.length, 'the crew invitation answered (6f 02)', 8000);
      await sleep(1000);
      P.social.crew.toggle(false);
      const ok = box.title === 'Crew' && /^WebScout has invited you to join .+\.  Do you accept\?\r?\nWARNING: This will reduce your reputation in all organizations except \S+ below zero!$/.test(box.text);
      return { pass: ok && lineOk && !social.model.crew, title: box.title, text: box.text };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    const w = frame?.contentWindow as any;
    await Promise.race([w?.mxoPlay?.actions?.logout?.(), sleep(30000)]).catch(() => null);
    frame?.remove();
  }
  out.pass = !out.error && Object.keys(steps).length === 4 && Object.values(steps).every((s) => s.pass);
  log(`invites e2e: ${JSON.stringify(out)}`);
  return out;
}
