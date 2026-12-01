/**
 * play.html?e2e=parity&steps=split: the stock split (docs/PARITY-GAPS.md #12, src/ui/items/split.ts) through its
 * windows, against the server's answers. Code Bit 1 (7332) from ?additem when the bag has fewer than eight.
 *   1. Right-click the stack: PopupMenu.uia with "Split Quantity..."; choose it: "Choose Amount" (DepositWithdraw.uia),
 *      Total = the stack, Amount = 1; Up twice → 3; OK: 3 on the cursor; click a free slot of the page:
 *      68 <src> <dest> 03 00 00 00 00 → the server's 69 01 (source) and 5e (a stack of 3).
 *   2. Again with 2 typed into the amount, dropped on that new stack: 68 … 02 → it holds 5.
 *   3. Cancel in "Choose Amount" and Escape with a split on the cursor send nothing.
 *   4. A split dropped on the page's empty space goes where client.dll sends it (the page's first stack of the item
 *      under 20, else its first free slot; nothing when that is the source).
 *   5. The stacks are merged back (67), so reruns on one database start from one stack.
 */
import type { Hud } from '../index';
import { currentItems } from '../items';
import { bagSlots } from '../../net/items';
import { pageDropTarget } from '../items/split';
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

const GOID = 7332; // Code Bit 1

export async function splitE2e(hud: Hud, chat: (t: string) => void) {
  const w = await until(() => currentItems?.inventory ? currentItems : null, 'the inventory window (uia HUD)', 30000);
  const inv = w.inventory!, sp = inv.split, st = hud.state;
  const stacks = () => [...st.inventory.values()].filter((i) => i.goid === GOID && i.slot >= 1 && i.slot <= 96).sort((a, b) => a.slot - b.slot);
  const total = () => stacks().reduce((n, i) => n + i.count, 0);
  const sentSince = (mark: number) => w.cx.log.slice(mark).filter((l) => l.rpc.startsWith('68') || l.rpc.startsWith('67')).map((l) => l.rpc);
  const r: Record<string, unknown> = {};

  // One stack of at least eight to start from (reruns merge their leftovers first).
  for (let tries = 0; stacks().length > 1 && tries < 6; tries++) {
    const s = stacks().sort((a, b) => b.count - a.count);
    const from = s[s.length - 1].slot, n = s.length;
    inv.drop(from, s[0].slot);
    await until(() => stacks().length < n || (st.inventory.get(from)?.count ?? 0) < s[s.length - 1].count, 'leftover stacks merged (67)', 6000).catch(() => {});
  }
  for (let i = 0; total() < 8 && i < 10; i++) { const t = total(); chat(`?additem ${GOID}`); await until(() => total() > t, `?additem ${GOID}`, 8000); }
  const src0 = stacks().sort((a, b) => b.count - a.count)[0];
  if (!src0 || src0.count < 8) throw new Error(`no stack of eight Code Bits (${JSON.stringify(stacks().map((i) => [i.slot, i.count]))})`);
  const src = src0.slot, count0 = src0.count, total0 = total();
  r.source = { slot: src, count: count0 };

  w.toggle('inventory', true);
  const page = Math.floor((src - 1) / 16);
  inv.bag(page);
  await sleep(300);
  const cell = (s: number) => inv.view.el.querySelector<HTMLElement>(`.uia-cell[data-slot="${s}"]`);
  const rightClick = (s: number) => {
    const el = cell(s);
    if (!el) throw new Error('no cell for slot ' + s);
    const b = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }));
  };
  const amountInput = () => sp.amountView?.node('Bank_Edit_DepositAmount')?.input;
  const openChoose = async () => {
    rightClick(src);
    await until(() => sp.menuOpen, 'PopupMenu.uia on the right click', 3000);
    const row = sp.menuView!.el.querySelector<HTMLElement>('.split-row[data-action="split"]');
    const text = row?.textContent?.trim() ?? '';
    clickWidget(row, 'Split Quantity...');
    await until(() => sp.amountOpen, 'Choose Amount', 3000);
    return text;
  };

  // 1. Split Quantity... → Choose Amount → Up ×2 → OK → a free slot of the page.
  const menuText = await openChoose();
  const v = sp.amountView!;
  r.dialog = { menu: menuText, title: v.node('Bank_Title')?.el.textContent?.trim(), total: v.node('Bank_Label_BalanceAmount')?.el.textContent?.trim(), amount: amountInput()?.value, labels: [v.node('Bank_Label_Balance')?.el.textContent?.trim(), v.node('Bank_Label_Deposit')?.el.textContent?.trim()] };
  clickWidget(v.node('Bank_Button_Up')?.el, 'Up');
  clickWidget(v.node('Bank_Button_Up')?.el, 'Up');
  const up = amountInput()?.value;
  clickWidget(v.node('Bank_Button_OK')?.el, 'OK');
  const carry1 = sp.carry ? { ...sp.carry } : null;
  const dest = bagSlots(page).find((s) => !st.inventory.has(s)) ?? bagSlots(page === 5 ? 0 : page + 1).find((s) => !st.inventory.has(s));
  if (!dest) throw new Error('no free slot near the stack');
  if (Math.floor((dest - 1) / 16) !== page) { inv.bag(Math.floor((dest - 1) / 16)); await sleep(200); }
  let mark = w.cx.log.length;
  clickWidget(cell(dest), 'the free slot ' + dest);
  await until(() => st.inventory.get(dest)?.count === 3 && st.inventory.get(src)?.count === count0 - 3, 'the server split (69 01, 5e)', 8000);
  r.first = { up, carry: carry1, dest, sent: sentSince(mark), counts: [st.inventory.get(src)?.count, st.inventory.get(dest)?.count] };
  inv.bag(page);
  await sleep(200);

  // 2. Typed 2, dropped on the new stack: it joins it.
  await openChoose();
  const input = amountInput()!;
  input.value = '2';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const typed = input.value;
  clickWidget(sp.amountView!.node('Bank_Button_OK')?.el, 'OK');
  if (Math.floor((dest - 1) / 16) !== page) { inv.bag(Math.floor((dest - 1) / 16)); await sleep(200); }
  mark = w.cx.log.length;
  clickWidget(cell(dest), 'the new stack');
  await until(() => st.inventory.get(dest)?.count === 5 && st.inventory.get(src)?.count === count0 - 5, 'the split onto the stack (69 01 ×2)', 8000);
  r.second = { typed, sent: sentSince(mark), counts: [st.inventory.get(src)?.count, st.inventory.get(dest)?.count] };
  inv.bag(page);
  await sleep(200);

  // 3. Cancel, and Escape with the split on the cursor: nothing is sent.
  mark = w.cx.log.length;
  await openChoose();
  clickWidget(sp.amountView!.node('Bank_Button_Cancel')?.el, 'Cancel');
  const cancelled = !sp.amountOpen && !sp.carry;
  await openChoose();
  clickWidget(sp.amountView!.node('Bank_Button_OK')?.el, 'OK');
  const carrying = !!sp.carry;
  dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(500);
  w.toggle('inventory', true); // in case the HUD's Escape closed it too
  inv.bag(page);
  r.cancel = { cancelled, carrying, escaped: !sp.carry, sent: sentSince(mark) };

  // 4. On the page's empty space: where client.dll sends it.
  await openChoose();
  clickWidget(sp.amountView!.node('Bank_Button_OK')?.el, 'OK');
  const expect = pageDropTarget(bagSlots(page), src, (s) => st.inventory.get(s));
  const before = { src: st.inventory.get(src)?.count ?? 0, at: expect != null ? st.inventory.get(expect)?.count ?? 0 : 0 };
  mark = w.cx.log.length;
  clickWidget(inv.view.node('Inventory_List')?.el, 'the bag page');
  if (expect != null) await until(() => (st.inventory.get(expect)?.count ?? 0) === before.at + 1 && st.inventory.get(src)?.count === before.src - 1, `the page drop into slot ${expect}`, 8000);
  else await sleep(800);
  r.page = { expect, sent: sentSince(mark), carry: !!sp.carry };

  // 5. Merge everything back into the source (67).
  for (let tries = 0; stacks().length > 1 && tries < 6; tries++) {
    const other = stacks().find((i) => i.slot !== src)!;
    const n = stacks().length;
    inv.drop(other.slot, src);
    await until(() => stacks().length < n, 'the merge back (67)', 6000).catch(() => {});
  }
  r.after = { stacks: stacks().map((i) => `${i.slot}×${i.count}`), total: total(), total0 };

  const d = r.dialog as any, f = r.first as any, s2 = r.second as any, c = r.cancel as any, p = r.page as any;
  const want68 = (s: number, t: number, n: number) => `68 ${h2(s)} ${h2(t)} ${h2(n)} 00 00 00 00`;
  const pass = d.menu === 'Split Quantity...' && d.title === 'Choose Amount' && d.total === String(count0) && d.amount === '1'
    && f.up === '3' && f.carry?.amount === 3 && f.sent.includes(want68(src, dest, 3))
    && s2.typed === '2' && s2.sent.includes(want68(src, dest, 2))
    && c.cancelled && c.carrying && c.escaped && c.sent.length === 0
    && (p.expect == null ? p.sent.length === 0 : p.sent.includes(want68(src, p.expect, 1))) && !p.carry
    && total() === total0;
  return { pass, ...r };
}
const h2 = (n: number) => n.toString(16).padStart(2, '0');
