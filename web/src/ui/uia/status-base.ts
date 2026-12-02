/**
 * Status window Base tab text formatting and tooltips (Status_Base.uia, 0xb2001649), as client.dll's ViewStatusBase
 * renders them (viewstatusbase.cpp, 0x620f1c60 + 0x620f1a90):
 *
 *  - StatusBase_HandleText ([esi+0xdc]): character handle.
 *  - StatusBase_NameText ([esi+0xe0], 0x620f1d70..0x620f1e09): "%s %s" (0x6287b7d0) of first and last name.
 *  - StatusBase_LevelText ([esi+0xe4], 0x620f1e2e..0x620f1e70): string 0x24000112 ("%I") with player level.
 *  - StatusBase_ExperienceText ([esi+0xe8], 0x620f1e74..0x620f1efd):
 *      exp >= expTotal(51) - 1 (0x625d86c0(0x33) - 1): string 0x0200014d ("XP at Maximum").
 *      else: string 0x8000003e ("%U/%U") with (exp, expTotal(levelForExp(exp) + 1)), comma-grouped
 *            (e.g. "296,082,500/314,625,000" in native 04-hud-status.jpg).
 *  - StatusBase_InfoText ([esi+0xec], 0x620f1f03..0x620f1f40): string 0x7a00023f ("%U") with Info (comma-grouped).
 *  - StatusBase_{Belief,Perception,Focus,Reason,Vitality}Text (0x620f1f45..0x620f1f9f -> SetAttribute 0x620f1a90):
 *      Reads (base, bonus) via 0x621d5ad0; draws plain integer `base + bonus` via 0x24000112 ("%I", no "(N spent)"
 *      suffix, matching native 04-hud-status.jpg).
 *      Text colour (0x0d, 0x620f1b22..0x620f1b4e): 0xFFFFFFFF (#ffffff) when bonus == 0, 0xFF00FF00 (#00ff00) when
 *      bonus > 0, 0xFFFF0000 (#ff0000) when bonus < 0.
 *      Tooltip (0x620f1b54..0x620f1b9f): title string (0x7a000205..0x7a000209) + newline + string 0xd8000005
 *      ("Base: {c:00FFFF}%i{/c}\r\nBonus: {c:00FFFF}%i{/c}") formatted with (base, bonus).
 */
import { expDisplay } from './player-experience';

export const STATUS_BASE_STRINGS = {
  intFmt: 0x24000112,   // "%I"
  expFmt: 0x8000003e,   // "%U/%U"
  infoFmt: 0x7a00023f,  // "%U"
  expMax: 0x0200014d,   // "XP at Maximum"
  attrTip: 0xd8000005,  // "Base: {c:00FFFF}%i{/c}\r\nBonus: {c:00FFFF}%i{/c}"
} as const;

export const STATUS_ATTR_COLORS = {
  normal: '#ffffff',   // 0xFFFFFFFF (0x620f1b2a)
  buffed: '#00ff00',   // 0xFF00FF00 (0x620f1b32)
  debuffed: '#ff0000', // 0xFFFF0000 (0x620f1b43)
} as const;

export interface StatusBaseAttribute {
  name: string;
  widget: string;
  id: number;
  titleId: number;
}

/** Order matches ViewStatusBase::Update (0x620f1f45..0x620f1f9f). */
export const STATUS_BASE_ATTRIBUTES: readonly StatusBaseAttribute[] = [
  { name: 'Belief',     widget: 'StatusBase_BeliefText',     id: 0x52, titleId: 0x7a000205 },
  { name: 'Perception', widget: 'StatusBase_PerceptionText', id: 0x4f, titleId: 0x7a000207 },
  { name: 'Focus',      widget: 'StatusBase_FocusText',      id: 0x4e, titleId: 0x7a000206 },
  { name: 'Reason',     widget: 'StatusBase_ReasonText',     id: 0x51, titleId: 0x7a000208 },
  { name: 'Vitality',   widget: 'StatusBase_VitalityText',   id: 0x54, titleId: 0x7a000209 },
];

type StrLookup = (id: number) => string | undefined;

const fmtNum = (n: number) => Math.trunc(n).toLocaleString('en-US');

/** Strips client rich-text colour/style tags ({c:RRGGBB}, {/c}, {b}, {/b}, {i}, {/i}) for plain HTML tooltips. */
function stripMarkup(s: string): string {
  return s.replace(/\{(?:c:[0-9a-fA-F]{6}|\/c|b|\/b|i|\/i)\}/g, '').replace(/\r\n/g, '\n');
}

function replacePlaceholders(template: string, args: readonly (string | number)[]): string {
  let i = 0;
  return template.replace(/%[uUiIdDsS]/g, () => (i < args.length ? String(args[i++]) : ''));
}

/** StatusBase_ExperienceText: "cur/next" comma-grouped via 0x8000003e, or 0x0200014d ("XP at Maximum") at cap. */
export function statusExperienceText(str: StrLookup, exp: number): string {
  const e = Math.max(0, Math.floor(exp));
  const d = expDisplay(e);
  if (d.atMax) return str(STATUS_BASE_STRINGS.expMax) ?? 'XP at Maximum';
  const tpl = str(STATUS_BASE_STRINGS.expFmt) ?? '%U/%U';
  return replacePlaceholders(tpl, [fmtNum(e), fmtNum(d.next!)]);
}

export interface StatusAttributeDisplay {
  text: string;
  color: string;
  tooltip: string;
}

/** StatusBase_*Text (ViewStatusBase::SetAttribute, 0x620f1a90): plain integer total, buff/debuff colour, Base/Bonus tooltip. */
export function statusAttributeDisplay(
  str: StrLookup,
  attr: StatusBaseAttribute,
  base: number | undefined,
  bonus = 0,
): StatusAttributeDisplay {
  const title = str(attr.titleId) ?? attr.name;
  if (base === undefined) return { text: '?', color: STATUS_ATTR_COLORS.normal, tooltip: title };
  const total = base + bonus;
  const color = bonus > 0 ? STATUS_ATTR_COLORS.buffed : bonus < 0 ? STATUS_ATTR_COLORS.debuffed : STATUS_ATTR_COLORS.normal;
  const bodyTpl = stripMarkup(str(STATUS_BASE_STRINGS.attrTip) ?? 'Base: %i\nBonus: %i');
  const body = replacePlaceholders(bodyTpl, [Math.trunc(base), Math.trunc(bonus)]);
  return { text: fmtNum(total), color, tooltip: `${title}\n${body}` };
}
