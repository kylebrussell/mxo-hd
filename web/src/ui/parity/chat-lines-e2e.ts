/**
 * play.html?e2e=chatlines: chat lines drawn as client.dll's line builder (0x62068300, src/net/game.ts chatPrefix), with
 * WebScout in an iframe standing beside us (area chat reaches 50 m):
 *   area   WebScout says a line          -> our text pane "WebScout: <text>"
 *   shout  WebScout /shout (28 10 01)    -> "WebScout shouts>: <text>", the 2e bShout byte set
 *   tell   WebScout tells us             -> "WebScout whispers><text>"; our /r -> "whisper to WebScout><text>" at home and
 *          "WebRunner whispers><text>" at WebScout
 *          a tell to a handle nobody has -> "<handle> does not exist or is not online." and no "whisper to" line
 *   room   a chat room line              -> "[<room>] WebScout: <text>"
 */
import type { Hud } from '../index';

export interface ChatLinesE2eOptions { hud: Hud; log(s: string): void; peerUrl: string }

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

export async function chatLinesE2e(o: ChatLinesE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const tag = Date.now().toString(36);
  /** A drawn row of our chat window whose text is exactly `text`, and the pane it is in. */
  const row = (doc: Document, text: string) => {
    const el = [...doc.querySelectorAll<HTMLElement>('[data-chat-index]')].find((r) => r.dataset.text === text);
    return el ? { text: el.dataset.text, pane: el.closest('[data-name]')?.getAttribute('data-name') ?? null } : null;
  };
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`chatlines ${name}: ${JSON.stringify(steps[name])}`);
  };
  let frame: HTMLIFrameElement | null = null;
  try {
    frame = document.createElement('iframe');
    Object.assign(frame.style, { position: 'fixed', right: '8px', bottom: '8px', width: '480px', height: '300px', zIndex: '50', border: '1px solid #3f3', background: '#000' });
    frame.src = o.peerUrl;
    document.body.append(frame);
    const win = await until(() => (frame!.contentWindow as any)?.mxoSocial && (frame!.contentWindow as any).mxoHud?.state.self.name === 'WebScout' && (frame!.contentWindow as any), 'WebScout in world with its slash commands (mxoSocial)', 120000, 500);
    const peer = win.mxoHud as Hud;
    const feet = (window as any).mxoPlay?.state?.net?.feet as number[] | undefined;
    if (feet) await win.mxoPlay.walkTo(feet[0] + 120, feet[2] + 60).catch(() => null);
    await until(() => [...st.entities.values()].some((e) => e.kind === 'player' && e.name === 'WebScout'), 'WebRunner to see WebScout', 20000);

    await step('area', async () => {
      peer.core.submitChat(`area ${tag}`, 'area');
      const want = `WebScout: area ${tag}`;
      const r = await until(() => row(document, want), want);
      return { pass: r.pane === 'Chat_List_Anchor', ...r };
    });
    await step('shout', async () => {
      const at = st.chat.length;
      peer.core.submitChat(`/shout over here ${tag}`, 'area');
      const want = `WebScout shouts>: over here ${tag}`;
      const r = await until(() => row(document, want), want).catch((e) => {
        const seen = st.chat.slice(at).filter((c) => c.line.text.includes('over here')).map((c) => ({ ...c.line }));
        const mine = peer.state.chat.filter((c) => c.line.text.includes('over here')).map((c) => ({ ...c.line }));
        throw new Error(`${(e as Error).message}; seen ${JSON.stringify(seen)}; peer ${JSON.stringify(mine)}; peer sys ${JSON.stringify(peer.state.chat.slice(-3).map((c) => c.line.text))}`);
      });
      const shout = st.chat.slice(at).find((c) => c.line.text === `over here ${tag}`)?.line.shout === true;
      return { pass: shout, shout, ...r };
    });
    await step('tell', async () => {
      peer.core.submitChat(`/t WebRunner psst ${tag}`, 'area');
      const inWant = `WebScout whispers>psst ${tag}`;
      const inRow = await until(() => row(document, inWant), inWant);
      hud.core.submitChat(`/r back ${tag}`, 'area');
      const outWant = `whisper to WebScout>back ${tag}`;
      const outRow = await until(() => row(document, outWant), outWant);
      const peerWant = `WebRunner whispers>back ${tag}`;
      const peerRow = await until(() => row(frame!.contentDocument!, peerWant), peerWant);
      // a tell nobody can take: no "whisper to" line, the stock refusal instead (2c, 0x622564b0 -> 0x3e000008)
      hud.core.submitChat(`/t NoSuchHandle${tag} lost ${tag}`, 'area');
      const failWant = `NoSuchHandle${tag} does not exist or is not online.`;
      const failRow = await until(() => row(document, failWant), failWant);
      const noEcho = !row(document, `whisper to NoSuchHandle${tag}>lost ${tag}`);
      return { pass: noEcho, inRow, outRow, peerRow, failRow, noEcho };
    });
    await step('room', async () => {
      const room = `r${tag}`;
      hud.core.submitChat(`/roomcreate ${room}`, 'area');
      await sleep(800);
      peer.core.submitChat(`/roomenter ${room}`, 'area');
      await sleep(800);
      peer.core.submitChat(`/room ${room} hello ${tag}`, 'area');
      const want = `[${room}] WebScout: hello ${tag}`;
      const r = await until(() => row(document, want), want);
      return { pass: true, ...r };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    const w = frame?.contentWindow as any;
    await Promise.race([w?.mxoPlay?.actions?.logout?.(), sleep(30000)]).catch(() => null);
    frame?.remove();
  }
  out.pass = !out.error && Object.keys(steps).length === 4 && Object.values(steps).every((s) => s.pass);
  log(`chatlines e2e: ${JSON.stringify(out)}`);
  return out;
}
