/**
 * play.html?e2e=hudtooltips: verifies stock 7.6005 .uia Tooltip_ID (+0x70) tooltips across HUD layouts and stock
 * ToolBar.uia ability/tactic slot tooltips (client.dll 0x628b93f0 -> 0x62434560, 0x621e9260, 0x62103a8a, 0x621043da).
 *
 *  1. Stock .uia Tooltip_ID tooltips applied by UiaView.build (render.ts):
 *     - Tabs.uia: Tab_Button_Options -> "Options Panel" (no invented "Options Menu").
 *     - Compass.uia: Compass_Button_Character -> "Character", Compass_Button_Mission -> "Operations",
 *       Compass_PVP_Indicator -> PvP warning string (with .uia-tip for hover).
 *     - ToolBar.uia: ToolBar_StylePickerButton -> Close Combat dropdown help, ToolBar_FreeFirePickerButton -> Free
 *       Attack dropdown help.
 *     - Chat_Text.uia: Chat_Text_Button_Community -> "Friends", Chat_Text_Button_Chat -> "Chat Options",
 *       ChatOptions_SubMenu -> "Emotes and Commands", CUIButton-0 -> "Resize Chat Window".
 *     - Map.uia & Crew.uia: zoom/filter/coords/close/pin controls and title bar help strings.
 *  2. Stock ToolBar tactic slot tooltips:
 *     - Button_Force_Combat -> "Self Defense\nYou are using basic hand to hand combat." (default 17 SelfDefenseAbility).
 *     - Button_Free_Fire -> "" when bare fists (no invented "Free Fire (R)").
 *  3. Stock ToolBar loaded ability slot tooltips:
 *     - Loads Awakened (2, capped leveled) and Hyper-Sprint (184, rank >= 2 active) if not already on the bar,
 *       verifies both match formatAbilityTooltip (Level 1/50 vs omitted level + IS Cost / Memory Cost / Re-use Timer,
 *       zero raw {c:...} or %1z/%2I placeholders), and verifies an empty slot has empty title.
 */
import type { Hud } from '../index';
import { isAbilityDescriptor } from '../../net/items';
import { abilities } from '../../combat/e2e-abilities';
import { formatAbilityTooltip } from './toolbar-tooltips';

export interface HudTooltipsE2eOptions {
  hud: Hud;
  log(s: string): void;
}

const AWAKENED = 2;
const HYPER_SPRINT = 184;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);

async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 80): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}

const EXPECTED_UIA_TIPS: Record<string, string> = {
  Tab_Button_Options: 'Options Panel',
  Compass_Button_Character: 'Character',
  Compass_Button_Mission: 'Operations',
  Compass_PVP_Indicator: "This PvP indicator will warn you when you're in an area where other players can attack you.",
  ToolBar_StylePickerButton: 'Use this dropdown slot to select your Close Combat style.',
  ToolBar_FreeFirePickerButton: 'Use this dropdown slot to select your Free Attack style.',
  Chat_Text_Button_Community: 'Friends',
  Chat_Text_Button_Chat: 'Chat Options',
  ChatOptions_SubMenu: 'Emotes and Commands',
  'CUIButton-0': 'Resize Chat Window',
  Map_Button_ZoomIn: 'Zoom in',
  Map_Button_ZoomOut: 'Zoom out',
  Map_Check_Show_Legend: 'Map filters',
  Map_Check_Show_Coords: 'Location',
  Map_Label_Location: 'Survey your surroundings and seek out points of interest.',
  Map_Button_Close: 'Close',
  Map_Check_Pin: 'Pin',
  Crew_Label_Name: 'Manage your crew resources, and recruit new teammates.',
  Crew_Button_Close: 'Close',
  Crew_Check_Pin: 'Pin',
};

function paneNum(): number {
  const txt = q('[data-name="Text_ToolBar_Pane"] .uia-text')?.dataset.src
    ?? q('[data-name="Text_ToolBar_Pane"]')?.textContent?.trim();
  return Number(txt) || 1;
}

export async function hudTooltipsE2e(o: HudTooltipsE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const ab = abilities(hud);
  const out: Record<string, unknown> = {};
  let loadedHere: number[] = [];
  let steppedPane = false;
  try {
    await until(() => !!q('[data-name="Tab_Button_Options"]') && !!q('[data-name="Button_Force_Combat"]') && st.known.length > 0, 'HUD mounted with known abilities', 25000);
    await hud.data.ready;

    // Ensure Hyper-Sprint (184) is owned & both Awakened (2) and Hyper-Sprint (184) are loaded on the bar.
    const owned = () => st.known.some((k) => k.id === HYPER_SPRINT && isAbilityDescriptor(k.descriptor));
    if (!owned()) {
      hud.send.chat(`?additem ${(0x80000000 + HYPER_SPRINT * 1024) >>> 0}`);
      await until(() => [...st.inventory.values()].some((i) => i.goid === 46), 'Hyper-Sprint code in bag', 10000);
      hud.send.chat('?codeupload');
      await until(() => owned(), 'Hyper-Sprint in archive', 10000);
    }
    const wantLoad = [AWAKENED, HYPER_SPRINT].filter((id) => !ab.loadedIds().has(id));
    if (wantLoad.length) {
      const failed = await ab.load(wantLoad);
      if (failed.length) throw new Error(`failed to load ${JSON.stringify(failed)}`);
      loadedHere = wantLoad.filter((id) => id !== AWAKENED);
    }
    const sortedLoaded = () => [...st.loaded.entries()].sort((a, b) => a[0] - b[0]);
    await until(() => sortedLoaded().some(([, a]) => a.id === HYPER_SPRINT), 'Hyper-Sprint loaded onto ToolBar', 10000);

    const sorted = sortedLoaded();
    const sprintIdx = sorted.findIndex(([, a]) => a.id === HYPER_SPRINT);
    const sprintEntry = sorted[sprintIdx]![1];
    const targetPane = Math.floor(sprintIdx / 10);
    const sprintSlot = (sprintIdx % 10) + 1;
    const nextBtn = q('[data-name="Button_ToolBar_Next"]');
    for (let guard = 0; guard < 10; guard++) {
      if (paneNum() === targetPane + 1) break;
      nextBtn?.click();
      steppedPane = true;
      await sleep(80);
    }

    const sprintNamed = await hud.data.ability(HYPER_SPRINT);
    const sprintFields = await hud.data.abilityFields(HYPER_SPRINT);
    const wantSprint = formatAbilityTooltip({
      name: sprintNamed.name,
      level: sprintEntry.level,
      fields: sprintFields,
      str: (id) => hud.data.str(id),
    });
    const wantForceCombat = 'Self Defense\nYou are using basic hand to hand combat.';

    await until(() => {
      const fc = q('[data-name="Button_Force_Combat"]')?.title;
      const sp = q(`[data-name="Button_Item${sprintSlot}"]`)?.title;
      return fc === wantForceCombat && sp === wantSprint;
    }, 'Force Combat and Hyper-Sprint stock tooltips to resolve', 15000);

    // 1. Check all expected stock .uia Tooltip_ID tooltips.
    const uiaMissing: string[] = [];
    for (const [name, want] of Object.entries(EXPECTED_UIA_TIPS)) {
      const el = q(`[data-name="${name}"]`);
      const got = el?.title ?? '';
      if (got !== want) uiaMissing.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
    const hoverTargetsOk = !!q('[data-name="Compass_PVP_Indicator"]')?.classList.contains('uia-tip');

    // 2. Check ToolBar tactic tooltips (Force Combat + Free Fire).
    const fcBtnTip = q('[data-name="Button_Force_Combat"]')?.title ?? '';
    const fcIconTip = q('[data-name="Image_Icon_ForceCombat"]')?.title ?? '';
    const ffBtnTip = q('[data-name="Button_Free_Fire"]')?.title ?? '';
    const ffKind = q('[data-name="Image_Icon_FreeFire"]')?.dataset.freefire ?? '';
    const tacticsOk = fcBtnTip === wantForceCombat && fcIconTip === wantForceCombat && (ffKind === 'fists' ? ffBtnTip === '' : ffBtnTip.length > 0);

    // 3. Check Hyper-Sprint slot + Awakened slot (if on same pane) + empty slot.
    const sprintTip = q(`[data-name="Button_Item${sprintSlot}"]`)?.title ?? '';
    const sprintIconTip = q(`[data-name="Image_Icon${sprintSlot}"]`)?.title ?? '';
    const awakenedIdx = sorted.findIndex(([, a]) => a.id === AWAKENED);
    let awakenedOk = true;
    let awakenedTip = '';
    if (awakenedIdx >= 0 && Math.floor(awakenedIdx / 10) === targetPane) {
      const awSlot = (awakenedIdx % 10) + 1;
      const awEntry = sorted[awakenedIdx]![1];
      const awWant = formatAbilityTooltip({
        name: (await hud.data.ability(AWAKENED)).name,
        level: awEntry.level,
        fields: await hud.data.abilityFields(AWAKENED),
        str: (id) => hud.data.str(id),
      });
      await until(() => q(`[data-name="Button_Item${awSlot}"]`)?.title === awWant, 'Awakened tooltip', 10000);
      awakenedTip = q(`[data-name="Button_Item${awSlot}"]`)?.title ?? '';
      awakenedOk = awakenedTip === awWant && awakenedTip.includes('Level ');
    }
    let emptySlotChecked = false;
    let emptySlotOk = true;
    for (let i = 1; i <= 10; i++) {
      const btn = q(`[data-name="Button_Item${i}"]`);
      if (btn?.classList.contains('uia-hidden')) {
        emptySlotChecked = true;
        if (btn.title !== '' || (q(`[data-name="Image_Icon${i}"]`)?.title ?? '') !== '') emptySlotOk = false;
        break;
      }
    }
    const noLeakedTokens = !/\{c:|%[0-9][A-Za-z]/.test(sprintTip) && !/\{c:|%[0-9][A-Za-z]/.test(fcBtnTip) && !sprintTip.includes('(level');
    const slotsOk = sprintTip === wantSprint && sprintIconTip === wantSprint && awakenedOk && emptySlotOk && noLeakedTokens;

    out.uiaChecked = Object.keys(EXPECTED_UIA_TIPS).length;
    out.uiaMissing = uiaMissing;
    out.hoverTargetsOk = hoverTargetsOk;
    out.forceCombat = { btn: fcBtnTip, icon: fcIconTip, want: wantForceCombat };
    out.freeFire = { kind: ffKind, btn: ffBtnTip };
    out.sprint = { slot: sprintSlot, got: sprintTip, want: wantSprint };
    out.awakened = { got: awakenedTip, ok: awakenedOk };
    out.emptySlot = { checked: emptySlotChecked, ok: emptySlotOk };
    out.pass = uiaMissing.length === 0 && hoverTargetsOk && tacticsOk && slotsOk;
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
    out.pass = false;
  } finally {
    if (steppedPane) {
      const prevBtn = q('[data-name="Button_ToolBar_Previous"]');
      for (let guard = 0; guard < 10 && paneNum() !== 1; guard++) { prevBtn?.click(); await sleep(40); }
    }
    if (loadedHere.length) {
      try { await ab.unload(loadedHere); } catch {}
    }
  }
  (window as unknown as { __mxoE2e?: unknown }).__mxoE2e = out;
  log('E2E hudtooltips: ' + JSON.stringify(out));
  return out;
}
