/** The client's small dialogs: TextEntry_Dialog.uia (names), MessageBox.uia (yes/no, OK), DepositWithdraw.uia (amounts). */
import { Win, fmtInfo, type WinHost } from './win';
import { AmountEntry } from '../items/split';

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

export interface AmountBoxOptions {
  title: string;
  /** The total's label ("Info Bank balance:", "Your Information total:", "Total:") and the total itself. */
  totalLabel: string;
  total: number;
  amountLabel: string;
  /** The amount it starts at (default 1); never more than the total. */
  start?: number;
  onOpen?: (w: Win) => void;
}

/**
 * The client's amount dialog, DepositWithdraw.uia (view 0x2e, viewdepositwithdraw.cpp): a title, a total, the amount
 * with Up / Down (1, Shift 10, Ctrl ×100) and typing, OK and Cancel; the amount never passes the total (0x620ab860).
 * Resolves with the amount on OK (0 included), null on Cancel / Close. Without the layout: window.prompt.
 */
export async function amountBox(host: WinHost, o: AmountBoxOptions): Promise<number | null> {
  const entry = new AmountEntry(o.total);
  entry.set(o.start ?? 1);
  const l = await host.layout('bank');
  if (!l) { const v = window.prompt(`${o.title}\n${o.totalLabel} ${o.total}\n${o.amountLabel}`, String(entry.amount)); return v === null ? null : entry.typed(v); }
  const w = new Win(host, 'amount-' + Math.random().toString(36).slice(2, 7), l);
  const v = w.view;
  v.text('Bank_Title', o.title);
  v.text('Bank_Label_Balance', o.totalLabel);
  v.text('Bank_Label_BalanceAmount', fmtInfo(o.total));
  v.text('Bank_Label_Deposit', o.amountLabel);
  const input = v.node('Bank_Edit_DepositAmount')?.input;
  const render = () => { if (input && input.value !== String(entry.amount)) input.value = String(entry.amount); v.disabled('Bank_Button_OK', entry.amount > entry.total); };
  render();
  w.show(true);
  o.onOpen?.(w);
  setTimeout(() => { input?.focus(); input?.select(); }, 0);
  return new Promise((resolve) => {
    let done = false;
    const finish = (n: number | null) => { if (done) return; done = true; w.show(false); resolve(n); };
    v.onClick('Bank_Button_OK', () => finish(entry.amount));
    for (const b of ['Bank_Button_Cancel', 'Bank_Button_Close']) v.onClick(b, () => finish(null));
    v.onClick('Bank_Button_Up', (e) => { entry.up(e.shiftKey, e.ctrlKey); render(); });
    v.onClick('Bank_Button_Down', (e) => { entry.down(e.shiftKey, e.ctrlKey); render(); });
    if (input) {
      input.inputMode = 'numeric';
      input.addEventListener('input', () => { entry.typed(input.value); render(); });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(entry.amount);
        else if (e.key === 'Escape') finish(null);
        else if (e.key === 'ArrowUp') { e.preventDefault(); entry.up(e.shiftKey, e.ctrlKey); render(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); entry.down(e.shiftKey, e.ctrlKey); render(); }
      });
    }
    w.onClose = () => finish(null);
  });
}
