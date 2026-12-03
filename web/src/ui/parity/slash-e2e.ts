/**
 * play.html?e2e=slash: PARITY-GAPS #26, stock slash commands the web lacked or sent wrong:
 *   dance     /dance1../dance5 send stance 34 11..15 (client.dll 0x622235e0: 0x11 + n - 1); /dance one of them
 *   hardline  /hardline: the Operator's MessageBox "The closest synchronized hardline is <name> in <district>.  I've
 *             created a waypoint for you to follow." (0x02000142) and a waypoint at that hardline's booth
 *   [part 2: targeting and combat, ./combat-commands.ts]
 *   range        /range on the observer: "[WebWatcher] is N meters away." (N = ceil(distance / 100)); untargeted "Not a
 *                valid target."
 *   assist       /assist untargeted "Not a valid target.", /assist <yourself> "You cannot assist yourself.", /assist
 *                WebWatcher sends 81 50 <view u16> <spawn u8> 00
 *   face         /face on the observer turns you toward it
 *   targetdamage /targetdamage sends 3b
 *   targetenemy  /targetenemy targets the nearest living non-friend NPC within 5000, or says "No enemy target in range."
 *   attackfire   /attack runs Close Combat, /fire runs Fire! (the combat layer's engage / fire)
 *   use          /use 1 casts the shown page's first slot; /use 11 and /use 1 21 do nothing
 *   loc          /loc prints "X: %I  Y: %I  Z: %I" in metres (not the web's old "Location: x, y, z")
 *   [#35: stock lines]
 *   target       /target alone prints nothing, /target NoSuchHandle "Not a valid target.", /target webwatcher targets it
 *   blank        /say /shout /t /t WebWatcher /tc /cc /fc with no text print nothing and send no 28 / 29 (the web said
 *                "Usage: …")
 *   usage        the room commands print client.dll's own "usage: /roominvite room player" (and the others) with nothing
 *                sent; /room without text, and /invite with no name and no target, print nothing; /friend alone "You
 *                must specify a name to add to your contact list.", /friend <yourself> "You can't add yourself to your
 *                contacts list!", no 80 d6; /roomcreate room:password topic sends 81 c0 room, topic, password
 *   details      /r and /reply print "Unrecognized command.  Please try again." (client.dll registers neither) and send no
 *                tell; /details WebWatcher opens your own Info (0x6225a08f reads no argument): 81 92 with your handle
 *   version      /version prints "Version: 7.6005" (0x600000f3 with the build's FileVersion 76.0.0.5) and sends nothing
 */
import type { Hud } from '../index';
import { extraWaypoints } from '../uia/missions';

export interface SlashE2eOptions { hud: Hud; log(s: string): void; feet?(): readonly number[] | null }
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
    // ---- part 2: targeting and combat
    const st = hud.state;
    const sysSince = (n: number) => st.chat.slice(n).filter((c) => c.line.kind === 'system').map((c) => c.line.text);
    const run = async (line: string, ms = 400) => { const n = st.chat.length; chat(line); await sleep(ms); return sysSince(n); };
    const watcher = await until(() => [...st.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebWatcher' && e.pos), 'the observer WebWatcher in view', 15000);
    const targetOf = async (view: number | null) => { hud.send.target(view); await until(() => (st.target ?? null) === view, `target ${view}`, 4000); };
    const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    await step('range', async () => {
      await targetOf(watcher.view);
      const feet = o.feet?.() ?? null;
      const on = await run('/range');
      await targetOf(null);
      const off = await run('/range');
      const want = feet && watcher.pos ? `[WebWatcher] is ${Math.ceil(dist(watcher.pos, feet) / 100)} meters away.` : null;
      return { pass: on.length === 1 && on[0] === want && off.length === 1 && off[0] === 'Not a valid target.', on, off, want };
    });
    await step('assist', async () => {
      await targetOf(null);
      const none = await run('/assist');
      const self = await run('/assist ' + st.self.name);
      const n = sent.length;
      const named = await run('/assist WebWatcher');
      const rec = sent.slice(n).find((b) => b[0] === 0x81 && b[1] === 0x50);
      const want = [0x81, 0x50, watcher.view & 0xff, (watcher.view >> 8) & 0xff, watcher.spawn & 0xff, 0];
      return { pass: none[0] === 'Not a valid target.' && self[0] === 'You cannot assist yourself.' && named.length === 0 && !!rec && rec.join() === want.join(), none, self, named, rec: rec ?? null };
    });
    await step('face', async () => {
      const cam = (window as any).mxoPlay.cam;
      await targetOf(watcher.view);
      const feet = o.feet?.();
      const want = feet && watcher.pos ? Math.atan2(watcher.pos[0] - feet[0], watcher.pos[2] - feet[2]) : NaN;
      cam.yaw = want + 2;
      const lines = await run('/face');
      const d = Math.abs(Math.atan2(Math.sin(cam.yaw - want), Math.cos(cam.yaw - want)));
      await targetOf(null);
      return { pass: d < 1e-6 && lines.length === 0, yaw: cam.yaw, want, lines };
    });
    await step('targetdamage', async () => {
      const n = sent.length;
      const lines = await run('/targetdamage');
      const rec = sent.slice(n).find((b) => b.length === 1 && b[0] === 0x3b);
      return { pass: !!rec && lines.length === 0, lines };
    });
    await step('targetenemy', async () => {
      await targetOf(null);
      const feet = o.feet?.();
      const lines = await run('/targetenemy', 800);
      const cand = feet ? [...st.entities.values()].filter((e) => e.kind === 'npc' && !e.isDead && e.pos && dist(e.pos, feet) <= 5000).sort((a, b) => dist(a.pos!, feet) - dist(b.pos!, feet)) : [];
      const t = st.target != null ? st.entities.get(st.target) : undefined;
      const ok = cand.length
        ? !!t && t.kind === 'npc' && !!t.pos && !!feet && dist(t.pos, feet) <= 5000 && lines.length === 0
        : t == null && lines[0] === 'No enemy target in range.';
      const r = { pass: ok, lines, target: t ? { name: t.name, d: t.pos && feet ? Math.round(dist(t.pos, feet)) : null } : null, nearest: cand[0] ? { name: cand[0].name, d: Math.round(dist(cand[0].pos!, feet!)) } : null };
      await targetOf(null);
      return r;
    });
    await step('attackfire', async () => {
      const act = (window as any).mxoPlay.combat?.act;
      if (!act) return { pass: false, error: 'no combat layer' };
      const calls: string[] = [];
      const e0 = act.engage, f0 = act.fire;
      act.engage = () => { calls.push('engage'); return false; }; act.fire = () => { calls.push('fire'); return false; };
      let lines: string[] = [];
      try { lines = [...await run('/attack'), ...await run('/fire')]; } finally { act.engage = e0; act.fire = f0; }
      return { pass: calls.join() === 'engage,fire' && lines.length === 0, calls, lines };
    });
    await step('use', async () => {
      const casts: number[] = [];
      // WebRunner may have nothing loaded: then a stand-in in the first slot for the step (taken out after)
      const stub = st.loaded.size === 0 ? 0 : null;
      if (stub != null) st.loaded.set(stub, { id: 0x7fff0001, level: 1 });
      const c0 = hud.send.cast;
      hud.send.cast = (id: number) => { casts.push(id); };
      let lines: string[] = [];
      const pane = hud.hotbar?.pane ?? 0;
      const first = [...st.loaded.entries()].sort((a, b) => a[0] - b[0])[pane * 10]?.[1].id;
      try { lines = [...await run('/use 1'), ...await run('/use 11'), ...await run('/use 1 21')]; } finally { hud.send.cast = c0; if (stub != null) st.loaded.delete(stub); }
      return { pass: first != null && casts.join() === String(first) && lines.length === 0, casts, first: first ?? null, pane, stub: stub != null };
    });
    await step('loc', async () => {
      const feet = o.feet?.();
      const lines = await run('/loc');
      const c = (v: number) => Math.trunc(v * 0.01 + 0.5);
      const want = feet ? `X: ${c(feet[0])}  Y: ${c(feet[1])}  Z: ${c(feet[2])}` : null;
      return { pass: lines.length === 1 && lines[0] === want, lines, want };
    });
    // ---- #35: stock lines (client.dll 0x62259ac8 /target, 0x62249b30 blank chat text)
    // the client's own lines only (HudState.sys): the dev server's periodic "WebRunner" notice may land meanwhile
    const own = async (line: string, ms = 400) => {
      const lines: string[] = [];
      const sys0 = st.sys;
      st.sys = function (this: typeof st, text: string, ...rest: unknown[]) { lines.push(text); return (sys0 as any).call(this, text, ...rest); } as typeof st.sys;
      try { chat(line); await sleep(ms); } finally { st.sys = sys0; }
      return lines;
    };
    await step('target', async () => {
      await targetOf(null);
      const none = await own('/target');
      const miss = await own('/target NoSuchHandle');
      const hit = await own('/target webwatcher');
      const got = await until(() => st.target === watcher.view, 'the observer targeted', 4000).catch(() => false);
      await targetOf(null);
      return { pass: none.length === 0 && miss.length === 1 && miss[0] === 'Not a valid target.' && hit.length === 0 && !!got, none, miss, hit, targeted: !!got };
    });
    await step('blank', async () => {
      const n = sent.length;
      const lines: string[] = [];
      for (const l of ['/say', '/shout  ', '/t', '/t WebWatcher', '/tc', '/cc', '/fc']) lines.push(...await own(l, 250));
      const chatRecs = sent.slice(n).filter((b) => b[0] === 0x28 || b[0] === 0x29); // chatTo / tellTo
      return { pass: lines.length === 0 && chatRecs.length === 0, lines, sent: sent.slice(n).map((b) => b.slice(0, 2).map((x) => x.toString(16).padStart(2, '0')).join(' ')) };
    });
    await step('usage', async () => {
      await targetOf(null);
      const n = sent.length;
      const tag = Math.floor(Math.random() * 1e5).toString(36);
      const got: Record<string, string[]> = {};
      for (const l of ['/roominvite lobby', '/roomcreate', '/roomenter', '/roomleave', '/roomkick', '/room', '/room lobby', '/invite', '/friend', '/friend ' + st.self.name])
        got[l] = await own(l, 250);
      const quiet = sent.slice(n).filter((b) => (b[0] === 0x81 && b[1] >= 0xc0 && b[1] <= 0xe3) || (b[0] === 0x80 && b[1] === 0xd6) || b[0] === 0x28);
      const want: Record<string, string[]> = {
        '/roominvite lobby': ['usage: /roominvite room player'], '/roomcreate': ['usage: /roomcreate room[:password] [topic]'],
        '/roomenter': ['usage: /roomenter room[:password]'], '/roomleave': ['usage: /roomleave room'], '/roomkick': ['usage: /roomkick room player'],
        '/room': [], '/room lobby': [], '/invite': [], '/friend': ['You must specify a name to add to your contact list.'],
        ['/friend ' + st.self.name]: ["You can't add yourself to your contacts list!"],
      };
      const linesOk = Object.entries(want).every(([k, v]) => JSON.stringify(got[k]) === JSON.stringify(v));
      // a room the server creates: 81 c0 <room> <topic> <password> from "room:password topic"
      const m = sent.length;
      await own(`/roomcreate u${tag}:pw a quiet room`, 600);
      const create = sent.slice(m).find((b) => b[0] === 0x81 && b[1] === 0xc0);
      const text = create ? new TextDecoder().decode(new Uint8Array(create)) : '';
      const createOk = !!create && text.includes(`u${tag}`) && text.includes('a quiet room') && text.includes('pw');
      await own(`/roomleave u${tag}`, 300); await own(`/roomdestroy u${tag}`, 300);
      return { pass: linesOk && quiet.length === 0 && createOk, got, quietSends: quiet.length, createOk };
    });
    await step('details', async () => {
      // /r and /reply: not registered in client.dll (0x02000056 has no code refs): the stock unknown-command line, no tell.
      const n = sent.length;
      const r = await own('/r hello there', 300), reply = await own('/reply hello there', 300);
      const tells = sent.slice(n).filter((b) => b[0] === 0x28 || b[0] === 0x29);
      // /details reads no argument (0x6225a08f): your own Info, whatever follows.
      const px = (window as any).mxoParity;
      if (!px?.info) throw new Error('no parity mount');
      px.infoWin?.info?.show(false);
      const m = sent.length;
      await own('/details WebWatcher', 200);
      const d = await until(() => px.info.details?.handle === st.self.name && px.infoWin?.info?.isOpen && px.info.details, 'our own Info (81 92 -> 81 93)', 8000).catch(() => null);
      const ask = sent.slice(m).find((b) => b[0] === 0x81 && b[1] === 0x92);
      const askText = ask ? new TextDecoder().decode(new Uint8Array(ask.slice(2))).split(String.fromCharCode(0)).join('') : '';
      px.infoWin?.info?.show(false);
      const unknown = ['Unrecognized command.  Please try again.'];
      return {
        pass: JSON.stringify(r) === JSON.stringify(unknown) && JSON.stringify(reply) === JSON.stringify(unknown) && tells.length === 0 && !!d && askText.includes(st.self.name) && !askText.includes('WebWatcher'),
        r, reply, tells: tells.length, details: d?.handle ?? null, askText,
      };
    });
    // ---- #26 part 3: /version (client.dll 0x62259a28: "Version: %s" 0x600000f3, ./app-version.ts)
    await step('version', async () => {
      const n = sent.length;
      const lines = await own('/version', 250);
      return { pass: JSON.stringify(lines) === JSON.stringify(['Version: 7.6005']) && sent.length === n, lines };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    client.rpc = orig;
  }
  out.pass = !out.error && Object.keys(steps).length === 15 && Object.values(steps).every((s) => s.pass);
  log(`slash e2e: ${JSON.stringify(out)}`);
  return out;
}
