/**
 * play.html?e2e=chatinput: PARITY-GAPS #22, the chat input as client.dll's chat view runs it while you type
 * (../parity/chat-input.ts), with WebScout in an iframe for the tells:
 *   prompt   the prompt is the active channel's "Area>"
 *   tell     typing "/t WebScout " empties the input and the prompt reads "Tell WebScout>"; Enter sends the tell
 *            ("whisper to WebScout>…" once delivered) and the prompt is "Area>" again
 *   refused  "/cc " "/tc " "/fc ": in that group the prompt becomes "Crew>" … (Escape drops it); outside it the word
 *            goes, "You are not in a Crew." / "You are not on a Mission Team." / "You are not in a Faction." are
 *            printed and the prompt stays "Area>" (at least one refusal is required)
 *   own      "/s " on Area only removes the word
 *   reply    WebScout tells us; Reply Chat gives "Tell WebScout>", Escape drops it; Send Tell To Selected on
 *            WebScout targeted gives it too, and an empty Enter drops it without sending
 */
import type { Hud } from '../index';

export interface ChatInputE2eOptions { hud: Hud; log(s: string): void; peerUrl: string }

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

export async function chatInputE2e(o: ChatInputE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const tag = Date.now().toString(36);
  const input = () => document.querySelector<HTMLInputElement>('[data-name="Chat_Text_Input"] input');
  const prompt = () => document.querySelector<HTMLElement>('[data-name="Chat_Text_Input"] .uia-prompt')?.dataset.prompt ?? null;
  /** Types like a player: one character at a time, each an input event. */
  const type = (text: string) => {
    const el = input()!;
    el.focus();
    for (const ch of text) { el.value += ch; el.dispatchEvent(new Event('input')); }
  };
  const key = (k: string) => input()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  const row = (doc: Document, text: string) => [...doc.querySelectorAll<HTMLElement>('[data-chat-index]')].some((r) => r.dataset.text === text);
  const sysLines = (from: number) => st.chat.slice(from).map((c) => c.line.text);
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message, prompt: prompt(), value: input()?.value }; }
    log(`chatinput ${name}: ${JSON.stringify(steps[name])}`);
  };
  let frame: HTMLIFrameElement | null = null;
  try {
    await until(() => input(), 'the stock chat input', 60000, 300);
    frame = document.createElement('iframe');
    Object.assign(frame.style, { position: 'fixed', right: '8px', bottom: '8px', width: '480px', height: '300px', zIndex: '50', border: '1px solid #3f3', background: '#000' });
    frame.src = o.peerUrl;
    document.body.append(frame);
    const win = await until(() => (frame!.contentWindow as any)?.mxoHud?.state.self.name === 'WebScout' && (frame!.contentWindow as any), 'WebScout in world', 120000, 500);
    const peer = win.mxoHud as Hud;
    const feet = (window as any).mxoPlay?.state?.net?.feet as number[] | undefined;
    if (feet) await win.mxoPlay.walkTo(feet[0] + 120, feet[2] + 60).catch(() => null);
    const scout = await until(() => [...st.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebScout'), 'WebRunner to see WebScout', 20000);

    await step('prompt', async () => {
      const p = await until(() => prompt(), 'a prompt with data-prompt');
      return { pass: p === 'Area>', prompt: p };
    });
    await step('tell', async () => {
      type('/t WebScout');
      const before = prompt();
      type(' ');
      const during = await until(() => prompt() === 'Tell WebScout>' && prompt(), '"Tell WebScout>"', 3000);
      const emptied = input()!.value === '';
      type(`hi ${tag}`);
      key('Enter');
      const want = `whisper to WebScout>hi ${tag}`;
      await until(() => row(document, want), want);
      await until(() => row(frame!.contentDocument!, `WebRunner whispers>hi ${tag}`), 'WebScout to get the tell');
      const after = prompt();
      return { pass: before === 'Area>' && emptied && after === 'Area>', before, during, emptied, after };
    });
    await step('refused', async () => {
      // each word either switches the line (a group you're in: "Crew>") or is refused with client.dll's line
      const groups = [
        { word: '/cc ', name: 'Crew>', line: 'You are not in a Crew.', inIt: !!(st.crew || st.self.crewId) },
        { word: '/tc ', name: 'Team>', line: 'You are not on a Mission Team.', inIt: !!(st.team || st.self.teamId) },
        { word: '/fc ', name: 'Faction>', line: 'You are not in a Faction.', inIt: !!st.self.factionId },
      ];
      const seen: Record<string, unknown>[] = [];
      for (const g of groups) {
        const at = st.chat.length;
        type(g.word);
        if (g.inIt) await until(() => prompt() === g.name, `"${g.name}"`, 3000).catch(() => null);
        else await until(() => sysLines(at).includes(g.line), `"${g.line}"`, 3000).catch(() => null);
        const v = input()!.value, p = prompt(), refused = sysLines(at).includes(g.line);
        key('Escape');
        const ok = v === '' && (g.inIt ? p === g.name && !refused : p === 'Area>' && refused);
        seen.push({ word: g.word.trim(), inIt: g.inIt, v, p, refused, ok, back: prompt() });
      }
      const refusals = seen.filter((x) => !x.inIt).length;
      return { pass: refusals > 0 && seen.every((x) => x.ok && x.back === 'Area>'), refusals, seen };
    });
    await step('own', async () => {
      type('/s ');
      const v = input()!.value, p = prompt();
      key('Escape');
      return { pass: v === '' && p === 'Area>', v, p };
    });
    await step('reply', async () => {
      peer.core.submitChat(`/t WebRunner ping ${tag}`, 'area');
      await until(() => row(document, `WebScout whispers>ping ${tag}`), 'the tell from WebScout');
      hud.replyChat();
      const replied = await until(() => prompt() === 'Tell WebScout>' && prompt(), 'Reply Chat\'s "Tell WebScout>"', 3000);
      key('Escape');
      const escaped = prompt();
      hud.send.target(scout.view);
      await until(() => st.target === scout.view, 'WebScout targeted');
      hud.tellSelected();
      const selected = await until(() => prompt() === 'Tell WebScout>' && prompt(), 'Send Tell To Selected\'s "Tell WebScout>"', 3000);
      const lines = st.chat.length;
      key('Enter');
      await sleep(800);
      const sentNothing = !st.chat.slice(lines).some((c) => c.mine);
      const afterEmpty = prompt();
      return { pass: escaped === 'Area>' && sentNothing && afterEmpty === 'Area>', replied, escaped, selected, sentNothing, afterEmpty };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    const w = frame?.contentWindow as any;
    await Promise.race([w?.mxoPlay?.actions?.logout?.(), sleep(30000)]).catch(() => null);
    frame?.remove();
  }
  out.pass = !out.error && Object.keys(steps).length === 5 && Object.values(steps).every((s) => s.pass);
  log(`chatinput e2e: ${JSON.stringify(out)}`);
  return out;
}
