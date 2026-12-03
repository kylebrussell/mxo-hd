/**
 * play.html?e2e=parity&steps=chatoptions: the stock Chat Options window (docs/PARITY-GAPS.md #14, ./chat-options.ts),
 * through its widgets:
 *   1. The chat's options button opens Chat_Options.uia on Streams (the stream rows, the active-channel dropdown).
 *   2. Colors: seven channel rows; Area's swatch opens ColorPick.uia at Area's colour; the Red slider dragged to its end
 *      and Green / Blue to theirs make it #ff0000; Accept there and in Chat Options: a new area line is drawn red.
 *   3. Options: the eight option rows (enabled, at client.dll defaults); Large; Accept: a new line in the large font.
 *   4. Streams: the dropdown on Crew, Accept: the chat's active channel is Crew.
 *   5. Default on each tab and Accept: the colormap's colour, the small font and Area again (reruns start clean).
 */
import type { Hud } from '../index';
import { chatOptionsNow } from '../uia/hud';
import { hudPrefs } from '../prefs';
import { COLOR_ROWS, DEFAULT_CHAT_OPTIONS, OPTION_ROWS, parseColor } from './chat-options';
import { clickWidget } from './e2e';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 8000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const sameColor = (a: string | null | undefined, b: string | null | undefined) => {
  const x = parseColor(a ?? ''), y = parseColor(b ?? '');
  if (!x || !y) { const p = document.createElement('i'); const norm = (c: string) => { p.style.color = ''; p.style.color = c; document.body.append(p); const v = getComputedStyle(p).color; p.remove(); return v; }; return norm(a ?? '') === norm(b ?? ''); }
  return x.every((v, i) => v === y[i]);
};

export async function chatOptionsE2e(hud: Hud) {
  const co = await until(() => chatOptionsNow, 'the uia HUD (Chat Options)', 30000);
  const prefs = hudPrefs();
  const v = co.view!, pick = co.pick!;
  const node = (name: string) => v.node(name)?.el as HTMLElement | undefined;
  const r: Record<string, any> = {};
  const say = async (tag: string) => {
    hud.core.submitChat(tag, 'area');
    return until(() => [...document.querySelectorAll<HTMLElement>('.uia-chatlines > *')].reverse().find((e) => Number(e.dataset.chatIndex) >= 0 && hud.state.chat.at(Number(e.dataset.chatIndex))?.line.text === tag), `our area line "${tag}"`, 8000);
  };
  const area0 = co.colorOf('Text_Chat_Area');

  // 1. Open: Streams (stock path: Chat_Text_Button_Chat -> Options).
  clickWidget(document.querySelector('[data-name="Chat_Text_Button_Chat"]'), 'the chat button');
  const optItem = await until(() => document.querySelector<HTMLElement>('[data-chat-menu="1"]:not(.uia-hidden) [data-action="options"]'), 'Chat popup > Options', 3000);
  clickWidget(optItem, 'Chat popup > Options');
  await until(() => co.open, 'Chat_Options.uia', 3000);
  r.open = { tab: co.tab, title: node('Chat_Label_Name')?.textContent?.trim(), streams: node('Chat_List_Streams')?.querySelectorAll('[data-stream]').length, dropdown: !!node('ChatOption_DropDown_ActiveChatTab')?.querySelector('select') };

  // 2. Colors: Area → ColorPick → red.
  clickWidget(node('ChatOptions_ColorTab'), 'Colors');
  await sleep(200);
  const rows = [...(node('ChatOption_ColorList')?.querySelectorAll<HTMLElement>('[data-style]') ?? [])];
  r.colors = { tab: co.tab, rows: rows.map((e) => e.textContent?.trim()), listShown: !node('ChatOption_ColorList')?.classList.contains('uia-hidden'), streamsHidden: node('Chat_List_Streams')?.classList.contains('uia-hidden') };
  const areaRow = rows.find((e) => e.dataset.style === 'Text_Chat_Area');
  clickWidget(areaRow?.querySelector('[data-name="Button_Color"]'), "Area's colour");
  await until(() => co.picking, 'ColorPick.uia', 3000);
  r.pick = { style: co.picking.style, start: co.picking.rgb.slice(), atArea: sameColor(`rgb(${co.picking.rgb.join(',')})`, area0) };
  const drag = (name: string, frac: number) => {
    const el = pick.node(name)!.el as HTMLElement, b = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: b.left + b.width * frac, clientY: b.top + b.height / 2 }));
    dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  };
  drag('Color_Slider_Red', 1.2); drag('Color_Slider_Green', -0.2); drag('Color_Slider_Blue', -0.2);
  r.pick.dragged = co.picking.rgb.slice();
  r.pick.label = pick.node('Color_Label_RVal')?.el.textContent?.trim();
  clickWidget(pick.node('Color_Button_OK')?.el, 'ColorPick Accept');
  await sleep(200);
  r.pick.closed = !co.picking;
  clickWidget(node('Chat_Button_Accept'), 'Chat Options Accept');
  await until(() => !co.open, 'Chat Options closed', 3000);
  r.saved = { area: prefs.prefs.chatColors.Text_Chat_Area, drawn: co.colorOf('Text_Chat_Area') };
  const tag = 'co' + Date.now().toString(36);
  const red = await say(tag + 'r');
  r.redLine = red.dataset.color;

  // 3. Options: the eight rows; Large.
  co.toggle(true);
  clickWidget(node('ChatOptions_OptionTab'), 'Options');
  await sleep(200);
  const opts = [...(node('ChatOption_OptionList')?.querySelectorAll<HTMLElement>('[data-option]') ?? [])];
  const checkedMap = Object.fromEntries(opts.map((e) => [e.dataset.option!, !!e.querySelector('[data-name="Check_Option"]')?.classList.contains('on')]));
  r.options = {
    tab: co.tab,
    rows: opts.map((e) => e.textContent?.trim()),
    enabled: opts.every((e) => !e.querySelector('[data-name="Check_Option"]')?.classList.contains('off')),
    checked: checkedMap,
  };
  clickWidget(node('Option_Font_Large'), 'Large');
  r.options.large = node('Option_Font_Large')?.classList.contains('on');
  clickWidget(node('Chat_Button_Accept'), 'Accept');
  await until(() => !co.open, 'Chat Options closed', 3000);
  const big = await say(tag + 'l');
  r.font = { saved: prefs.prefs.chatFont, line: big.dataset.font ?? big.style.fontSize };

  // 4. Streams: the active channel.
  co.toggle(true);
  clickWidget(node('ChatOptions_StreamTab'), 'Streams');
  await sleep(200);
  const sel = node('ChatOption_DropDown_ActiveChatTab')?.querySelector('select') as HTMLSelectElement | null;
  if (sel) { sel.value = 'crew'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
  clickWidget(node('Chat_Button_Accept'), 'Accept');
  await until(() => !co.open, 'Chat Options closed', 3000);
  r.channel = prefs.prefs.chatChannel;

  // 5. Default on each tab, Accept.
  co.toggle(true);
  for (const t of ['ChatOptions_ColorTab', 'ChatOptions_OptionTab', 'ChatOptions_StreamTab']) { clickWidget(node(t), t); await sleep(100); clickWidget(node('Chat_Button_Default'), 'Default'); }
  clickWidget(node('Chat_Button_Accept'), 'Accept');
  await until(() => !co.open, 'Chat Options closed', 3000);
  r.defaults = { colors: { ...prefs.prefs.chatColors }, font: prefs.prefs.chatFont, channel: prefs.prefs.chatChannel, area: co.colorOf('Text_Chat_Area'), areaWas: area0 };
  const plain = await say(tag + 'd');
  r.defaults.line = { color: plain.dataset.color, font: plain.dataset.font ?? plain.style.fontSize };

  const defaultsMatch = OPTION_ROWS.every((o) => r.options.checked[o.id] === DEFAULT_CHAT_OPTIONS[o.id]);
  const pass = r.open.tab === 'streams' && r.open.streams >= 8 && r.open.dropdown
    && r.colors.tab === 'colors' && r.colors.rows.length === COLOR_ROWS.length && r.colors.listShown && r.colors.streamsHidden
    && r.pick.style === 'Text_Chat_Area' && r.pick.atArea && r.pick.dragged.join() === '255,0,0' && r.pick.label === '255' && r.pick.closed
    && r.saved.area === '#ff0000' && sameColor(r.redLine, '#ff0000')
    && r.options.rows.length === OPTION_ROWS.length && r.options.enabled && defaultsMatch && r.options.large && r.font.saved === 3 && (r.font.line === '3' || r.font.line === '13px')
    && r.channel === 'crew'
    && Object.keys(r.defaults.colors).length === 0 && r.defaults.font === 0 && r.defaults.channel === 'area' && sameColor(r.defaults.area, area0) && sameColor(r.defaults.line.color, area0);
  return { pass, ...r };
}
