/**
 * Stock ToolBar.uia ability & tactic slot tooltips (client.dll 7.6005).
 *
 * Evidence in client.dll:
 * - FormatAbilityTooltip (0x621e9260, called by FormatTooltip 0x621eea70 at 0x621eec5d for GOID 0x2e ability proxies):
 *   - Title (0x621e6310): Info/InfoID name.
 *   - Level subtitle (0x621e92da..0x621e932b): when level > 0, if Ability/AbilityLevelCap (0x625161e0) > 0, formats
 *     0x7a00025e ("Level %I/%I"); else if Ability/AbilityRank (0x62515800) < 2, formats 0x7a000247 ("Level (%I)");
 *     otherwise omitted (single-level rank >= 2 abilities have no level line).
 *   - Body lines (0x621e9377..0x621e9560, joined by 0x7a00024a "\r\n"):
 *     - Ability/AbilityInnerStrengthCost (0x62515650) > 0 -> 0x7a00023a ("{c:DDE205}IS Cost: {/c}%i")
 *     - Ability/InventoryMemCost > 0                      -> 0x7a000239 ("{c:DDE205}Memory Cost: {/c}%I")
 *     - Ability/RecastTime (0x625195f0) > 0               -> 0x02000149 ("{c:DDE205}Re-use Timer: {/c}%gsecs")
 *   - MouseOverTextAddition (0x621e9a00 / 0x621eddae -> 0x62517a80): appends Ability/MouseOverTextAddition string when
 *     present (e.g. SelfDefenseAbility 17 -> 0x8800006b "You are using basic hand to hand combat."). Info/MoreInfoID is
 *     NOT read by 0x621eea70 (so beta template placeholders like %1z / %2I / S(%3I) in MoreInfoID never appear).
 * - ViewToolBar:
 *   - Hotbar slots 1..10 (0x621043da..0x621043f2): sets slot tooltip on Button_Item / Image_Icon; clears when empty
 *     (0x62104913).
 *   - Force Combat (0x6210633b..0x6210638e setup, 0x62103a8a..0x62103ab6 update): initial tooltip 0x520001e8
 *     ("Initiate Close-Quarters Interlock Combat"), updated via 0x621eea70 for the active Force Combat ability (default
 *     17 Self Defense) or selected weapon item.
 *   - Free Fire (0x62103cc1 empty, 0x62103e36..0x62103e62 armed): empty tooltip when bare fists; formatted item tooltip
 *     (name + 0x7a000267 "{c:DDE205}Range: {/c}%Im" when Range > 0) when a weapon is selected.
 */
import { fillParams, stripUiMarkup } from './render';
import type { MouseTextInfo } from './mouse-text';

export const TOOLBAR_TIP_STR = {
  levelCap: 0x7a00025e,         // "Level %I/%I"
  level: 0x7a000247,            // "Level (%I)"
  isCost: 0x7a00023a,           // "{c:DDE205}IS Cost: {/c}%i"
  memCost: 0x7a000239,          // "{c:DDE205}Memory Cost: {/c}%I"
  reuseTimer: 0x02000149,       // "{c:DDE205}Re-use Timer: {/c}%gsecs"
  range: 0x7a000267,            // "{c:DDE205}Range: {/c}%Im"
  forceCombatInit: 0x520001e8,  // "Initiate Close-Quarters Interlock Combat"
} as const;

export interface AbilityTooltipInput {
  name: string;
  level?: number;
  fields?: Record<string, number>;
  str?: (id: number) => string | undefined;
}

export interface WeaponTooltipInput {
  name: string;
  range?: number;
  str?: (id: number) => string | undefined;
}

/** Formats a float like C printf %g (6 significant digits, no trailing zeros). */
export function formatPrintfG(n: number): string {
  return Number.isFinite(n) ? Number(n.toPrecision(6)).toString() : '0';
}

function fmtTemplate(str: ((id: number) => string | undefined) | undefined, id: number, fallback: string, ...args: (string | number)[]): string {
  const raw = str?.(id) ?? fallback;
  let i = 0;
  const filled = raw.replace(/%g/g, () => String(args[i++] ?? ''));
  return stripUiMarkup(fillParams(filled, ...args.slice(i)));
}

/** A client string with %g and the other parameters filled, its {c:…} markup kept (MouseText.uia draws it). */
function fmtRich(str: ((id: number) => string | undefined) | undefined, id: number, fallback: string, ...args: (string | number)[]): string {
  const raw = str?.(id) ?? fallback;
  let i = 0;
  const filled = raw.replace(/%g/g, () => String(args[i++] ?? ''));
  return fillParams(filled, ...args.slice(i));
}

/**
 * The stock ToolBar ability tooltip as the record MouseText.uia shows (client.dll FormatTooltip 0x621eea70 for a 0x2e
 * ability proxy): the icon (+0x38, 0x621eebb2), the name as the title (0x621e6310), the level line as the description
 * (+0x0c, 0x621e9304 / 0x621e9320) and the cost / re-use lines as the statistics (+0x18, joined by 0x7a00024a), with
 * Ability/MouseOverTextAddition appended to them (0x621eddfd).
 */
export function abilityMouseText(input: AbilityTooltipInput & { icon?: string }): MouseTextInfo {
  const { name, fields, str } = input;
  const level = input.level ?? 0;
  const cap = fields?.['Ability/AbilityLevelCap'] ?? 0;
  const rank = fields?.['Ability/AbilityRank'] ?? 3;
  let description = '';
  if (level > 0) {
    if (cap > 0) description = fmtRich(str, TOOLBAR_TIP_STR.levelCap, 'Level %I/%I', level, cap);
    else if (rank < 2) description = fmtRich(str, TOOLBAR_TIP_STR.level, 'Level (%I)', level);
  }
  const stats: string[] = [];
  const isCost = fields?.['Ability/AbilityInnerStrengthCost'] ?? 0;
  if (isCost > 0) stats.push(fmtRich(str, TOOLBAR_TIP_STR.isCost, '{c:DDE205}IS Cost: {/c}%i', isCost));
  const memCost = fields?.['Ability/InventoryMemCost'] ?? 0;
  if (memCost > 0) stats.push(fmtRich(str, TOOLBAR_TIP_STR.memCost, '{c:DDE205}Memory Cost: {/c}%I', memCost));
  const recast = fields?.['Ability/RecastTime'] ?? 0;
  if (recast > 0) stats.push(fmtRich(str, TOOLBAR_TIP_STR.reuseTimer, '{c:DDE205}Re-use Timer: {/c}%gsecs', formatPrintfG(recast)));
  const noteId = fields?.['Ability/MouseOverTextAddition'];
  const note = noteId ? str?.(noteId) : undefined;
  if (note) stats.push(note);
  return { title: name, description, statistics: stats.join('\n'), icon: input.icon };
}

/** The stock item tooltip for a ToolBar weapon (FormatTooltip 0x621eea70): the name, and the Range line under it. */
export function weaponMouseText(input: WeaponTooltipInput & { icon?: string }): MouseTextInfo {
  const stats = input.range && input.range > 0 ? fmtRich(input.str, TOOLBAR_TIP_STR.range, '{c:DDE205}Range: {/c}%Im', Math.round(input.range)) : '';
  return { title: input.name, statistics: stats, icon: input.icon };
}

/** Formats a stock ToolBar ability tooltip (client.dll 0x621e9260 + 0x621edcb0). */
export function formatAbilityTooltip(input: AbilityTooltipInput): string {
  const { name, fields, str } = input;
  const lines: string[] = [stripUiMarkup(name)];
  const level = input.level ?? 0;
  const cap = fields?.['Ability/AbilityLevelCap'] ?? 0;
  // 0x621e92e1 initializes rank byte to 3 before 0x62515800 reads Ability/AbilityRank.
  const rank = fields?.['Ability/AbilityRank'] ?? 3;
  if (level > 0) {
    if (cap > 0) {
      lines.push(fmtTemplate(str, TOOLBAR_TIP_STR.levelCap, 'Level %I/%I', level, cap));
    } else if (rank < 2) {
      lines.push(fmtTemplate(str, TOOLBAR_TIP_STR.level, 'Level (%I)', level));
    }
  }
  const isCost = fields?.['Ability/AbilityInnerStrengthCost'] ?? 0;
  if (isCost > 0) lines.push(fmtTemplate(str, TOOLBAR_TIP_STR.isCost, 'IS Cost: %i', isCost));
  const memCost = fields?.['Ability/InventoryMemCost'] ?? 0;
  if (memCost > 0) lines.push(fmtTemplate(str, TOOLBAR_TIP_STR.memCost, 'Memory Cost: %I', memCost));
  const recast = fields?.['Ability/RecastTime'] ?? 0;
  if (recast > 0) lines.push(fmtTemplate(str, TOOLBAR_TIP_STR.reuseTimer, 'Re-use Timer: %gsecs', formatPrintfG(recast)));
  const noteId = fields?.['Ability/MouseOverTextAddition'];
  if (noteId) {
    const note = str?.(noteId);
    if (note) {
      const clean = stripUiMarkup(note);
      if (clean) lines.push(clean);
    }
  }
  return lines.join('\n');
}

/** Formats a stock ToolBar weapon tooltip (client.dll 0x621eea70: name + optional Range). */
export function formatWeaponTooltip(input: WeaponTooltipInput): string {
  const lines: string[] = [stripUiMarkup(input.name)];
  if (input.range && input.range > 0) {
    lines.push(fmtTemplate(input.str, TOOLBAR_TIP_STR.range, 'Range: %Im', Math.round(input.range)));
  }
  return lines.join('\n');
}
