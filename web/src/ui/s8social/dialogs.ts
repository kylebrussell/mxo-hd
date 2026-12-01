/** The client's small dialogs: TextEntry_Dialog.uia (names, amounts) and MessageBox.uia (yes/no, OK). */
import { Win, type WinHost } from './win';

/** Asks for a line of text; null when cancelled. `numeric` keeps digits only. */
export async function promptText(host: WinHost, title: string, initial = '', numeric = false): Promise<string | null> {
  const l = await host.layout('textEntry');
  if (!l) { const v = window.prompt(title, initial); return v === null ? null : numeric ? v.replace(/\D/g, '') : v; }
  const w = new Win(host, 'textentry-' + Math.random().toString(36).slice(2, 7), l);
  w.view.text('TextEntry_Title', title);
  const input = w.view.node('TextEntry_Text')?.input;
  if (input) { input.value = initial; if (numeric) input.inputMode = 'numeric'; }
  w.show(true);
  setTimeout(() => input?.focus(), 0);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null) => { if (done) return; done = true; w.show(false); resolve(v === null ? null : numeric ? v.replace(/\D/g, '') : v.trim()); };
    w.view.onClick('TextEntry_Button_OK', () => finish(input?.value ?? ''));
    w.view.onClick('TextEntry_Button_Cancel', () => finish(null));
    w.view.onClick('TextEntry_Button_Close', () => finish(null));
    input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(input.value); if (e.key === 'Escape') finish(null); });
    w.onClose = () => finish(null);
  });
}

/**
 * Yes/No (or OK when `ok`) message box; resolves true for Yes/OK. With `timeoutMs` the box answers No on its own when
 * the time runs out, showing the seconds left in its MB_TimeoutText (as the stock duel challenge does). `onOpen` gets
 * the window (tests click its buttons).
 */
export async function confirmBox(host: WinHost, title: string, text: string, ok = false, o: { timeoutMs?: number; onOpen?: (w: Win) => void } = {}): Promise<boolean> {
  const l = await host.layout('messageBox');
  if (!l) return ok ? (window.alert(text), true) : window.confirm(text);
  const w = new Win(host, 'mb-' + Math.random().toString(36).slice(2, 7), l);
  w.view.text('MB_Title', title);
  w.view.text('MB_Text', text);
  w.view.show('MB_TimeoutText', !!o.timeoutMs);
  w.view.show('MB_Button_OK', ok);
  w.view.show('MB_Button_Yes', !ok);
  w.view.show('MB_Button_No', !ok);
  w.show(true);
  o.onOpen?.(w);
  return new Promise((resolve) => {
    let done = false, timer = 0;
    const finish = (v: boolean) => { if (done) return; done = true; clearInterval(timer); w.show(false); resolve(v); };
    if (o.timeoutMs) {
      const end = performance.now() + o.timeoutMs;
      const tick = () => { const left = Math.ceil((end - performance.now()) / 1000); if (left <= 0) finish(false); else w.view.text('MB_TimeoutText', `${left}`); };
      tick();
      timer = window.setInterval(tick, 250);
    }
    w.view.onClick('MB_Button_Yes', () => finish(true));
    w.view.onClick('MB_Button_OK', () => finish(true));
    w.view.onClick('MB_Button_No', () => finish(false));
    w.onClose = () => finish(false);
  });
}
