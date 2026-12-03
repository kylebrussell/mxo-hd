/**
 * The chat's line limit, as client.dll keeps it.
 *
 * - cvar ChatScrollBackLines = 100 (registered at 0x627bee00: `push 0x64`, value at 0x629de854).
 * - Each chat pane holds at most that many lines: after adding one, the view removes items while the list's count
 *   (vtbl+0x17c) is above the cvar (0x62068a84..0x62068ac6, beside the line builder 0x62068300).
 * - The message store is trimmed against the same cvar (0x6225e0f2).
 *
 * The web redraws a pane from its model when the chat settings change (streams, font, timestamps), so the model keeps
 * both panes' worth: CHAT_MODEL_LINES. Older lines are let go from the model and from each pane's DOM.
 */
export const CHAT_SCROLLBACK_LINES = 100;
/** The HUD state's chat model: the System and Text panes' scrollback (./state.ts, a History ring). */
export const CHAT_MODEL_LINES = 2 * CHAT_SCROLLBACK_LINES;

/** How many of `count` rows go so that `max` remain. */
export const chatRowsToDrop = (count: number, max = CHAT_SCROLLBACK_LINES) => Math.max(0, count - max);

/**
 * Drops a list's oldest rows beyond `max` (0x62068a84), after the new rows are in. A reader who has scrolled up keeps
 * the same lines in view: the scroll position moves up by the height removed above them (one layout read, one batch
 * of removals). Returns how many rows were removed.
 */
export function trimChatList(list: HTMLElement, max = CHAT_SCROLLBACK_LINES): number {
  const drop = chatRowsToDrop(list.childElementCount, max);
  if (!drop) return 0;
  const first = list.firstElementChild as HTMLElement, keep = list.children[drop] as HTMLElement;
  const scrolled = list.scrollTop;
  const height = scrolled > 0 ? keep.offsetTop - first.offsetTop : 0;
  const range = document.createRange();
  range.setStartBefore(first);
  range.setEndBefore(keep);
  range.deleteContents();
  if (height) list.scrollTop = Math.max(0, scrolled - height);
  return drop;
}
