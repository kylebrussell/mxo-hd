/**
 * Splitting a bag stack as the stock client does (docs/PARITY-GAPS.md #12; client.dll 7.6005):
 *  1. Right-click a bag item: the bag view (0x6203f5a0, `MRCl`) opens PopupMenu.uia with "Split Quantity..." (string
 *     0xb2000034, event `CISQ`) when its check 0x621cd790 passes: a bag slot, a stackable item, at least two in the slot.
 *  2. "Split Quantity..." opens "Choose Amount" (0x6203d270): DepositWithdraw.uia (view 0x2e, viewdepositwithdraw.cpp,
 *     `Bank_Base`) with the title 0xaa0000b0, "Total:" (0xaa0000b1) over the stack's count and "Amount:" (0xaa0000b2)
 *     starting at 1. Up / Down step by 1 (Shift 10, Ctrl ×100; 0x620ab910 / 0x620ab960), typed digits append and
 *     Backspace drops the last one (0x620ab9c0), the amount never passes the total (0x620ab860).
 *     Quantity.uia (view 0x46, viewquantity.cpp) is not this dialog: client.dll builds it but never opens it.
 *  3. OK (`CICQ`) puts the amount on the cursor as a split drag (drag type 4); an amount of 0 puts nothing there.
 *  4. Dropping it (0x620a0000) sends `68 <source> <dest> <amount u32> 00`: on a bag slot, dest is that slot; on a bag
 *     page's empty space, dest is the page's first stack of the same item holding fewer than 20, else the page's first
 *     free slot, else 6b (none: the server picks); when that is the source itself nothing is sent.
 * The server answers with 69 01 / 5e / 5f (hds StackHandler), so the bag only follows the server.
 */
import { isBag } from '../../net/items';

export const SPLIT_STR = { menu: 0xb2000034, title: 0xaa0000b0, total: 0xaa0000b1, amount: 0xaa0000b2, count: 0x7a00023f } as const;
export const SPLIT_FALLBACK = { menu: 'Split Quantity...', title: 'Choose Amount', total: 'Total:', amount: 'Amount:' } as const;
export const CHOOSE_AMOUNT_LAYOUT = { key: 'chooseAmount', rid: 0x02000074, file: 'DepositWithdraw', root: 'Bank_Base' } as const;
export const ITEM_MENU_LAYOUT = { key: 'itemMenu', rid: 0x020000a1, file: 'PopupMenu', root: 'Popup_Frame' } as const;
/** A page drop joins a stack of the same item only while it holds fewer than this (0x620a0187: cmp eax, 0x14). */
export const PAGE_JOIN_BELOW = 20;
/** "No slot": the server takes the first free bag slot. */
export const NO_SLOT = 0x6b;

export interface StackLike { goid: number; count: number }

/** The menu offers "Split Quantity..." (client.dll 0x621cd790): a bag slot holding two or more. */
export const canSplit = (slot: number, it: StackLike | undefined) => isBag(slot) && !!it && it.count >= 2;

/** The amount in "Choose Amount", as client.dll's DepositWithdraw view keeps it. */
export class AmountEntry {
  amount: number;
  constructor(readonly total: number) { this.amount = Math.min(total, 1); }
  /** 0x620ab860: never more than the total. */
  set(v: number) { this.amount = Math.max(0, Math.min(this.total, Math.floor(Number.isFinite(v) ? v : 0))); return this.amount; }
  private step(shift: boolean, ctrl: boolean) { return (shift ? 10 : 1) * (ctrl ? 100 : 1); }
  up(shift = false, ctrl = false) { return this.set(this.amount + this.step(shift, ctrl)); }
  /** Down stops at 0 (0x620ab960). */
  down(shift = false, ctrl = false) { const s = this.step(shift, ctrl); return this.set(this.amount >= s ? this.amount - s : 0); }
  digit(d: number) { return this.set(this.amount * 10 + d); }
  backspace() { return this.set(Math.floor(this.amount / 10)); }
  /** Typed text: digits only, clamped. */
  typed(s: string) { const d = s.replace(/\D/g, ''); return this.set(d ? Number(d.slice(0, 9)) : 0); }
}

/**
 * Where a split dropped on a bag page's empty space goes (0x620a0127): the page's first stack of the same item holding
 * fewer than 20, else its first free slot, else 6b. Null when that is the source slot (the client sends nothing).
 */
export function pageDropTarget(page: readonly number[], source: number, at: (slot: number) => StackLike | undefined): number | null {
  const goid = at(source)?.goid;
  let free = NO_SLOT;
  let dest = NO_SLOT;
  for (const s of page) {
    const it = at(s);
    if (!it) { if (free === NO_SLOT) free = s; continue; }
    if (it.goid === goid && it.count < PAGE_JOIN_BELOW) { dest = s; break; }
  }
  if (dest === NO_SLOT) dest = free;
  return dest === source ? null : dest;
}

/**
 * Where a split dropped on a slot goes: that bag slot. Null for a worn slot, and for the source itself (put back: what
 * client.dll does there was not traced; the server would read it as "first free slot").
 */
export const slotDropTarget = (slot: number, source: number) => (isBag(slot) && slot !== source ? slot : null);

/** The split on the cursor (drag type 4). */
export interface SplitCarry { source: number; amount: number; goid: number }
