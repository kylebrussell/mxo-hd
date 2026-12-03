/**
 * Stock 7.6005 Item & Ability Details window (`InfoPanel.uia`, rid `0xb2001644`, `viewinfopanel.cpp`).
 *
 * Proved from `client.dll`:
 *  - `0x620b61a0` loads `InfoPanel.uia` (`0xb2001644`, root `CUIWindow-frame`) and binds:
 *    - `Info_Header` (`0x28000078` "Details"), `CUIButton-0` (close)
 *    - `Info_IconPlaceholder` (32×32 `.txa` icon)
 *    - `Info_NameData` (display name)
 *    - `Info_AbilityLevel` (`0x60000038` "Level: %I", shown for owned abilities, hidden for items at `0x620b684b`)
 *    - `Info_MoreInfo` (scrollable description from `Info/MoreInfoID`, scrollbar `Slider`)
 *    - `Info_StatsHeader` & `Info_MouseOver` (scrollable stats block from `0x621eea70`, scrollbar `Slider2`)
 *    - `Purity` (`MT_Purity0/1/2`) & `Stability` (`MT_Stability`) — hidden at `0x620b67be..0x620b67fe` unless
 *      code-fragment/crafted purity+stability metadata is present (`0x620b6804..0x620b694d`).
 *  - `0x6202277a` (`InfO` 4CC) closes competing info panels (`0x49..0x4c`), opens view `0x48` (`InfoPanel.uia`), and
 *    dispatches to `0x620b65d0` (item/ability descriptor) or `0x620b6980` (game-object template).
 *  - `0x621eea70..0x621ef62f` formats `Info_MouseOver` lines from GOB attributes + `stringtable_client`:
 *    `BaseDamage` / `DeltaDamage` (`0x7a000265` `[base-delta, base+delta]` / `0x7a000266`), `IsArmorPiercing`
 *    (`0x7a00025f`), `Range` (`0x7a000267`), `Charges` (`0x5e0000b6`), `RecastTime` (`0x7a0002a8`),
 *    `NonTradeable` (`0x7a000280`), `NonSellable` (`0x7a000281`), `CantBeRepaired` (`0x02000157`),
 *    `PurityCantDecay` (`0xc6002865`), `StabilityCantDecay` (`0xc6002866`), and `Requires:` (`0x7a000245`)
 *    with `ReqCharLevel` (`0x7a000261`) and `ReqAbilityID`/`ReqAbilityLevel` (`0x7a000249` / `0x7a000248`).
 */
import type { ModuleLayout, ModuleWindow, UiaModuleHost } from '../uia/modules';
import type { ItemsContext } from './context';
import type { Named } from '../data';
import { prerequisites } from '../install/gob-fields';
import { h } from '../dom';

export const INFO_PANEL_LAYOUT: ModuleLayout = {
  key: 'infoPanel',
  rid: 0xb2001644,
  file: 'InfoPanel',
  root: 'CUIWindow-frame',
};

/** Exact `stringtable_client` IDs used by `viewinfopanel.cpp` (`0x620b65d0`) and `0x621eea70`. */
export const INFO_PANEL_STR = {
  header: 0x28000078,            // "Details"
  level: 0x60000038,             // "Level: %I"
  charges: 0x5e0000b6,           // "Charges %I"
  reuseTime: 0x7a0002a8,         // "{c:DDE205}Reuse Time: {/c}%g secs"
  baseDamageRange: 0x7a000265,   // "{c:DDE205}Base Damage: {/c}%I - %I pts"
  baseDamageSingle: 0x7a000266,  // "{c:DDE205}Base Damage: {/c}%I pts"
  armorPiercing: 0x7a00025f,     // "Armor Piercing\r\n"
  range: 0x7a000267,             // "{c:DDE205}Range: {/c}%Im"
  nonTradeable: 0x7a000280,      // "{c:DDE205}May Not Be Given to Other Players{/c}"
  nonSellable: 0x7a000281,       // "{c:DDE205}May Not Be Given to Non-Player Characters{/c}"
  cantBeRepaired: 0x02000157,    // "{c:DDE205}Non-repairable{/c}"
  purityCantDecay: 0xc6002865,   // "{c:DDE205}Purity Can't Decay{/c}"
  stabilityCantDecay: 0xc6002866,// "{c:DDE205}Stability Can't Decay{/c}"
  requiresHeader: 0x7a000245,    // "\r\n{c:DDE205}Requires:{/c}\r\n"
  reqCharLevel: 0x7a000261,      // "Min character level at %I"
  reqAbilityLevel: 0x7a000249,   // "%s (%I)\r\n"
  reqAbility: 0x7a000248,        // "%s\r\n"
} as const;

export const INFO_PANEL_FALLBACK: Record<keyof typeof INFO_PANEL_STR, string> = {
  header: 'Details',
  level: 'Level: %I',
  charges: 'Charges %I',
  reuseTime: '{c:DDE205}Reuse Time: {/c}%g secs',
  baseDamageRange: '{c:DDE205}Base Damage: {/c}%I - %I pts',
  baseDamageSingle: '{c:DDE205}Base Damage: {/c}%I pts',
  armorPiercing: 'Armor Piercing',
  range: '{c:DDE205}Range: {/c}%Im',
  nonTradeable: '{c:DDE205}May Not Be Given to Other Players{/c}',
  nonSellable: '{c:DDE205}May Not Be Given to Non-Player Characters{/c}',
  cantBeRepaired: '{c:DDE205}Non-repairable{/c}',
  purityCantDecay: '{c:DDE205}Purity Can\'t Decay{/c}',
  stabilityCantDecay: '{c:DDE205}Stability Can\'t Decay{/c}',
  requiresHeader: '{c:DDE205}Requires:{/c}',
  reqCharLevel: 'Min character level at %I',
  reqAbilityLevel: '%s (%I)',
  reqAbility: '%s',
};

export type InfoPanelSubject =
  | { kind: 'item'; goid: number; slot?: number; count?: number }
  | { kind: 'ability'; id: number; level?: number };

export interface InfoFormatDeps {
  str(id: number): string | undefined;
  abilityName(id: number): string;
}

/** Simple `client.dll` printf substitution (`%I`, `%i`, `%g`, `%s`) matching `stringtable_client` templates. */
export function fmtInfoTemplate(template: string, ...args: (string | number)[]): string {
  let i = 0;
  return template.replace(/%(?:\d+\$)?[IigsdU]/g, () => String(args[i++] ?? '')).trim();
}

function fieldOf(f: Record<string, number>, ...keys: string[]): number | undefined {
  for (const k of keys) if (f[k] !== undefined) return f[k];
  return undefined;
}

function tpl(deps: InfoFormatDeps, key: keyof typeof INFO_PANEL_STR, ...args: (string | number)[]): string {
  const raw = deps.str(INFO_PANEL_STR[key]) ?? INFO_PANEL_FALLBACK[key];
  return fmtInfoTemplate(raw, ...args);
}

/**
 * Formats an item's `Info_MouseOver` lines in the exact `client.dll 0x621eea70` order using `stringtable_client`
 * templates and GOB fields (`Tool/*`, `InvItem/*`, `CodeObj/*`, and prerequisites).
 */
export function formatItemDetailsLines(
  fields: Record<string, number>,
  deps: InfoFormatDeps,
  meta?: { price?: number; complexity?: number; range?: number; count?: number },
): string[] {
  const lines: string[] = [];

  const charges = fieldOf(fields, 'Tool/Charges', 'CodeObj/Charges', 'Charges');
  if (charges && charges > 0) lines.push(tpl(deps, 'charges', charges));

  // client.dll 0x621eef10..0x621eefb0: BaseDamage ± DeltaDamage
  const baseDmg = fieldOf(fields, 'Tool/BaseDamage', 'BaseDamage');
  const deltaDmg = fieldOf(fields, 'Tool/DeltaDamage', 'DeltaDamage') ?? 0;
  if (baseDmg && baseDmg > 0) {
    if (deltaDmg > 0) lines.push(tpl(deps, 'baseDamageRange', baseDmg - deltaDmg, baseDmg + deltaDmg));
    else lines.push(tpl(deps, 'baseDamageSingle', baseDmg));
  }

  if (fieldOf(fields, 'Tool/IsArmorPiercing')) lines.push(tpl(deps, 'armorPiercing'));

  const range = fieldOf(fields, 'Tool/Range') ?? meta?.range;
  if (range && range > 0) lines.push(tpl(deps, 'range', range));

  if (fieldOf(fields, 'InvItem/NonTradeable', 'NonTradeable')) lines.push(tpl(deps, 'nonTradeable'));
  if (fieldOf(fields, 'InvItem/NonSellable', 'NonSellable')) lines.push(tpl(deps, 'nonSellable'));
  if (fieldOf(fields, 'InvItem/CantBeRepaired', 'CantBeRepaired')) lines.push(tpl(deps, 'cantBeRepaired'));
  if (fieldOf(fields, 'InvItem/PurityCantDecay', 'PurityCantDecay')) lines.push(tpl(deps, 'purityCantDecay'));
  if (fieldOf(fields, 'InvItem/StabilityCantDecay', 'StabilityCantDecay')) lines.push(tpl(deps, 'stabilityCantDecay'));

  const complexity = fieldOf(fields, 'InvItem/Complexity', 'Complexity') ?? meta?.complexity;
  if (complexity && complexity > 0) lines.push(`{c:DDE205}Complexity: {/c}${complexity}`);

  const price = fieldOf(fields, 'InvItem/VendorPrice', 'VendorPrice') ?? meta?.price;
  if (price && price > 0) lines.push(`{c:DDE205}Value: {/c}${price.toLocaleString()} Information`);

  if (meta?.count && meta.count > 1) lines.push(`{c:DDE205}Quantity: {/c}${meta.count}`);

  // Requirements block (0x621ef3aa..0x621ef597)
  const pre = prerequisites(fields);
  const reqs: string[] = [];
  if (pre.charLevel > 0) reqs.push(tpl(deps, 'reqCharLevel', pre.charLevel));
  for (const [abId, lvl] of pre.abilities) {
    const nm = deps.abilityName(abId);
    reqs.push(lvl > 0 ? tpl(deps, 'reqAbilityLevel', nm, lvl) : tpl(deps, 'reqAbility', nm));
  }
  if (reqs.length) {
    lines.push(tpl(deps, 'requiresHeader'));
    lines.push(...reqs);
  }
  return lines;
}

/**
 * Formats an ability's `Info_MouseOver` lines in the `client.dll 0x621eea70` style using `stringtable_client`
 * templates and `ABILITY_FIELDS` + `prerequisites()`.
 */
export function formatAbilityDetailsLines(
  fields: Record<string, number>,
  deps: InfoFormatDeps,
): string[] {
  const lines: string[] = [];

  const mem = fields['Ability/InventoryMemCost'];
  if (mem !== undefined && mem > 0) lines.push(`{c:DDE205}Memory Cost: {/c}${mem} MB`);

  const isCost = fields['Ability/AbilityInnerStrengthCost'];
  if (isCost !== undefined && isCost > 0) lines.push(`{c:DDE205}Inner Strength: {/c}${isCost}`);

  const recast = fields['Ability/RecastTime'];
  if (recast !== undefined && recast > 0) {
    const secs = Number.isInteger(recast) ? recast : +recast.toFixed(1);
    lines.push(tpl(deps, 'reuseTime', secs));
  }

  const cap = fields['Ability/AbilityLevelCap'];
  if (cap !== undefined && cap > 0) lines.push(`{c:DDE205}Max Level: {/c}${cap}`);

  const extraId = fields['Ability/MouseOverTextAddition'];
  if (extraId) {
    const extra = deps.str(extraId >>> 0);
    if (extra) lines.push(extra.trim());
  }

  const pre = prerequisites(fields);
  const reqs: string[] = [];
  if (pre.charLevel > 0) reqs.push(tpl(deps, 'reqCharLevel', pre.charLevel));
  for (const [abId, lvl] of pre.abilities) {
    const nm = deps.abilityName(abId);
    reqs.push(lvl > 0 ? tpl(deps, 'reqAbilityLevel', nm, lvl) : tpl(deps, 'reqAbility', nm));
  }
  if (reqs.length) {
    lines.push(tpl(deps, 'requiresHeader'));
    lines.push(...reqs);
  }
  return lines;
}

const CSS = `
.info-panel-scroll { padding: 2px 4px; overflow-y: auto; overflow-x: hidden; line-height: 1.25; }
.info-panel-name { display: flex; align-items: flex-start; padding: 2px 4px; word-break: break-word; }
.info-panel-level { display: flex; align-items: flex-start; justify-content: flex-end; padding: 2px 4px; }
`;
let cssAdded = false;

export function buildInfoPanel(host: UiaModuleHost, cx: ItemsContext) {
  if (!cssAdded) { document.head.append(h('style', {}, CSS)); cssAdded = true; }
  const l = host.layout(INFO_PANEL_LAYOUT.key);
  const view = l ? host.mount(l, [INFO_PANEL_LAYOUT.root], { id: 'infoPanel', visible: false, movable: true }) : undefined;
  if (!view) return undefined;

  let subject: InfoPanelSubject | null = null;
  let open = false;
  let ready = false;
  let reqId = 0;
  let resolved: {
    key: string;
    named: Named;
    fields: Record<string, number>;
    prereqs: Map<number, string>;
  } | null = null;

  const subjectKey = (s: InfoPanelSubject) => (s.kind === 'item' ? `item:${s.goid}` : `ability:${s.id}`);

  const close = () => {
    reqId++;
    open = false;
    ready = false;
    subject = null;
    resolved = null;
    host.setVisible('infoPanel', false);
  };

  view.onClick('CUIButton-0', close);
  const onKey = (e: KeyboardEvent) => {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  };
  addEventListener('keydown', onKey, true);

  // Scroll containers matching InfoPanel.uia (Slider -> Info_MoreInfo, Slider2 -> Info_MouseOver)
  const moreBox = view.content('Info_MoreInfo', 'uia-list info-panel-scroll')!;
  if (!moreBox.classList.contains('uia-noscrollbar')) view.bindScroll('Slider', moreBox);
  const statsBox = view.content('Info_MouseOver', 'uia-list info-panel-scroll')!;
  if (!statsBox.classList.contains('uia-noscrollbar')) view.bindScroll('Slider2', statsBox);

  const deps: InfoFormatDeps = {
    str: (id) => host.core.data.str(id),
    abilityName: (id) => resolved?.prereqs.get(id) ?? cx.core.named('ability', id).name,
  };

  function hidePurityStability() {
    for (const w of ['Purity', 'Stability', 'MT_Stability', 'MT_Purity0', 'MT_Purity1', 'MT_Purity2']) {
      view!.show(w, false);
    }
  }

  function render() {
    if (!open || !subject) return;
    view!.text('Info_Header', host.str(INFO_PANEL_STR.header) ?? INFO_PANEL_FALLBACK.header, host.color('Text_TitleBar', '#9cf'));
    hidePurityStability();
    const res = resolved?.key === subjectKey(subject) ? resolved : null;

    if (subject.kind === 'item') {
      const n = res?.named ?? cx.core.named('item', subject.goid);
      const f = res?.fields ?? cx.itemFieldsNow(subject.goid);
      view!.icon('Info_IconPlaceholder', n.icon);
      const nameBox = view!.content('Info_NameData', 'info-panel-name');
      if (nameBox) nameBox.replaceChildren(host.line(n.name, '', { color: host.color('Text_Normal', '#fff') }));
      // client.dll 0x620b684b: Info_AbilityLevel is hidden for items
      view!.show('Info_AbilityLevel', false);
      view!.text('Info_StatsHeader', '');
      moreBox.replaceChildren(
        n.description
          ? host.line(n.description, '', { color: host.color('Text_Normal', '#fff') })
          : host.line('', '', { color: host.color('Text_Disabled', '#888') }),
      );
      const lines = formatItemDetailsLines(f ?? {}, deps, {
        price: n.price,
        complexity: n.complexity,
        range: n.range,
        count: subject.count,
      });
      statsBox.replaceChildren(...lines.map((ln) => host.line(ln)));
      return;
    }

    // Ability subject (client.dll 0x620b6651..0x620b674d)
    const abSub = subject;
    const n = res?.named ?? cx.core.named('ability', abSub.id);
    const f = res?.fields ?? cx.fieldsNow(abSub.id);
    const lvl = abSub.level ?? cx.core.state.known.find((k) => k.id === abSub.id)?.level ?? 0;
    view!.icon('Info_IconPlaceholder', n.icon);
    const nameBox = view!.content('Info_NameData', 'info-panel-name');
    if (nameBox) nameBox.replaceChildren(host.line(n.name, '', { color: host.color('Text_Normal', '#fff') }));
    if (lvl > 0) {
      view!.show('Info_AbilityLevel', true);
      const lvlText = fmtInfoTemplate(host.core.data.str(INFO_PANEL_STR.level) ?? INFO_PANEL_FALLBACK.level, lvl);
      const lvlBox = view!.content('Info_AbilityLevel', 'info-panel-level');
      if (lvlBox) lvlBox.replaceChildren(host.txt(lvlText, host.color('Text_Normal', '#fff')));
    } else {
      view!.show('Info_AbilityLevel', false);
    }
    view!.text('Info_StatsHeader', '');
    moreBox.replaceChildren(
      n.description
        ? host.line(n.description, '', { color: host.color('Text_Normal', '#fff') })
        : host.line('', '', { color: host.color('Text_Disabled', '#888') }),
    );
    const lines = formatAbilityDetailsLines(f ?? {}, deps);
    statsBox.replaceChildren(...lines.map((ln) => host.line(ln)));
  }

  async function openItem(goid: number, opts?: { slot?: number; count?: number }) {
    const myReq = ++reqId;
    subject = { kind: 'item', goid, slot: opts?.slot, count: opts?.count };
    open = true;
    ready = false;
    resolved = null;
    render();
    host.setVisible('infoPanel', true);
    host.front('infoPanel');
    const [namedItem, f] = await Promise.all([cx.core.data.item(goid), cx.itemFields(goid)]);
    const prereqIds = [...prerequisites(f).abilities.keys()];
    const prereqEntries = prereqIds.length
      ? await Promise.all(prereqIds.map(async (pid) => [pid, (await cx.core.data.ability(pid)).name] as const))
      : [];
    if (myReq !== reqId || !open || subject?.kind !== 'item' || subject.goid !== goid) return;
    resolved = { key: `item:${goid}`, named: namedItem, fields: f, prereqs: new Map(prereqEntries) };
    render();
    ready = true;
  }

  async function openAbility(id: number, opts?: { level?: number }) {
    const myReq = ++reqId;
    subject = { kind: 'ability', id, level: opts?.level };
    open = true;
    ready = false;
    resolved = null;
    render();
    host.setVisible('infoPanel', true);
    host.front('infoPanel');
    const [namedAb, f] = await Promise.all([cx.core.data.ability(id), cx.fields(id)]);
    const prereqIds = [...prerequisites(f).abilities.keys()];
    const prereqEntries = prereqIds.length
      ? await Promise.all(prereqIds.map(async (pid) => [pid, (await cx.core.data.ability(pid)).name] as const))
      : [];
    if (myReq !== reqId || !open || subject?.kind !== 'ability' || subject.id !== id) return;
    resolved = { key: `ability:${id}`, named: namedAb, fields: f, prereqs: new Map(prereqEntries) };
    render();
    ready = true;
  }

  const win: ModuleWindow = { ids: ['infoPanel'], render };

  return {
    win,
    view,
    openItem,
    openAbility,
    close,
    render,
    get isOpen() { return open; },
    get ready() { return ready; },
    get subject() { return subject; },
    dispose() { removeEventListener('keydown', onKey, true); },
  };
}

export type InfoPanelWindow = ReturnType<typeof buildInfoPanel>;
