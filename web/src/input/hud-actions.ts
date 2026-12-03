/**
 * HUD actions through the action layer, without changes to src/ui: the HUD (src/ui/index.ts, src/ui/uia/hud.ts) reads
 * Enter, Tab, Escape, the digits and its panel letters on window itself. The InputManager claims those keys (stops
 * them before the HUD sees them) and the actions bound to them replay the HUD's own key, so the HUD's behaviour is
 * exactly what it was, under whatever binding the player chose. Escape stays the HUD's (it also closes things), and
 * Clear Target clears through the HUD's API instead.
 */
import type { Hud } from '../ui';
import type { InputManager } from './manager';

/** The HUD key each action stands for (the HUD's defaults). */
export const HUD_KEYS: Record<string, string> = {
  'chat.open': 'Enter',
  'target.next': 'Tab',
  'ui.abilities': 'KeyK', 'ui.inventory': 'KeyI', 'ui.team': 'KeyP', 'ui.missions': 'KeyJ', 'ui.map': 'KeyM',
  'ui.character': 'KeyU', 'ui.options': 'KeyO',
  'ui.hudEdit': 'F7',
};
for (let n = 1; n <= 10; n++) HUD_KEYS[`hotbar.slot${n}`] = `Digit${n % 10}`;

export function bindHudActions(input: InputManager, hud: () => Hud | undefined, canClearTarget: () => boolean = () => true): () => void {
  input.claim(Object.values(HUD_KEYS));
  const offs: (() => void)[] = [];
  for (const [action, code] of Object.entries(HUD_KEYS)) offs.push(input.register(action, () => { if (hud()) input.replay(code); }));
  offs.push(input.register('target.prev', () => {
    const h = hud();
    if (!h) return;
    const list = h.core.nearby().filter((x) => x.kind !== 'object');
    if (!list.length) return;
    const i = list.findIndex((x) => x.view === h.state.target);
    h.send.target(list[(i <= 0 ? list.length : i) - 1].view);
  }));
  // [world8 hotbar] Bar 1-10 show that pane of the tool bar, next / previous step through them, and the second row's
  // slots cast from it (the HUD's own arrows and buttons do the same).
  for (let n = 1; n <= 10; n++) {
    offs.push(input.register(`hotbar.bar${n}`, () => hud()?.hotbar?.setPane(n - 1)));
    offs.push(input.register(`hotbar.row2.slot${n}`, () => hud()?.hotbar?.cast(1, n - 1)));
  }
  // [parity] PARITY-GAPS #22 Reply Chat / Send Tell To Selected (ID_CONFIG_KEYS_CHAT_REPLY_CHAT 0x520001b9,
  // ID_CONFIG_KEYS_COMMCHAT_SEND_TELL 0x520001c2): the "Tell %s>" prompt (src/ui/parity/chat-input.ts)
  offs.push(input.register('chat.reply', () => hud()?.replyChat()));
  offs.push(input.register('chat.tellTarget', () => hud()?.tellSelected()));
  offs.push(input.register('hotbar.next', () => hud()?.hotbar?.step(1)));
  offs.push(input.register('hotbar.prev', () => hud()?.hotbar?.step(-1)));
  offs.push(input.register('target.clear', () => { if (!canClearTarget()) return; const h = hud(); if (h && h.state.target != null) h.send.target(null); }));
  return () => offs.forEach((f) => f());
}
