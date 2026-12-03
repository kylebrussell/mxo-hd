/**
 * The Status window's "Abilities" page: Status_Passive.uia (0xb200164c, `StatusPassive_MainWnd`), view 0x20, as client.dll's
 * viewstatuspassive.cpp fills it. Status_Common.uia's tabs switch the page (0x620f1160): Base (`StBa`) opens view 0x1d,
 * Combat (`StCo`) 0x1e, the tab labelled "Bonuses" (`StPa`) 0x1f (Status_Bonuses.uia) and the one labelled "Abilities"
 * (`StBo`) 0x20 (this page; the factory's jump table 0x62021a2c: 0x1f -> 0x620f64f0 viewstatusbonuses, 0x20 -> 0x620fb360
 * viewstatuspassive), closing the other three; Upgrade (`LUOp`) opens view 0x21, the Upgrade window (0x620f1255).
 *
 * The tree (`StatusPassive_AbilityTree`, "Loaded Abilities"), one row per loaded ability (0x620fb020):
 * - under its discipline's node (0x620fae40, made the first time one of its abilities is listed, at the end of the
 *   tree): the discipline is the ability itself when it has IsDiscipline, else its DisciplineBelongsTo (descriptor
 *   >> 10 & 0xfff), none (0x1000) for AbilityClass 1, 2 or 5 (0x62519560);
 * - the node: the discipline's icon and "%s Abilities" (0xb2000013) when the discipline itself is held, else
 *   "%s Abilities Partial" (0xb2000015) (0x621d5ad0 -> 0x625c2720), in Text_List_Header (0x629e5598), text style 7;
 * - the row: the ability's icon, its name in Text_Normal (0x629e5580) and, unless its AbilityRank is 2 (0x62515b20), "Level:
 *   %I" (0xb200004a) with the descriptor's level (& 0x3ff); a rank-2 ability's second column is drawn in Text_Disabled
 *   (0x629e558c) with no level. Its tooltip is FormatTooltip's ability record (MouseText.uia). Rows are 37 px (0x25).
 */
export const STATUS_PASSIVE_RID = 0xb200164c;
export const STATUS_PASSIVE_STR = {
  full: 0xb2000013,    // "%s Abilities"
  partial: 0xb2000015, // "%s Abilities Partial"
  level: 0xb200004a,   // "Level: %I"
} as const;
/** No discipline (0x62519560's 0x1000). */
export const NO_DISCIPLINE = 0x1000;

export interface PassiveDeps {
  /** The ability's GOB fields (undefined while they load). */
  fields(id: number): Record<string, number> | undefined;
  name(id: number): string;
  str(id: number): string | undefined;
}

export interface PassiveRow { id: number; level: number; name: string; levelText: string; rank2: boolean }
export interface PassiveGroup { discipline: number; name: string; label: string; partial: boolean; rows: PassiveRow[] }

const field = (f: Record<string, number> | undefined, k: string) => f?.['Ability/' + k] ?? f?.[k];

/** client.dll 0x62519560: the discipline an ability is listed under. */
export function disciplineOf(id: number, f: Record<string, number> | undefined): number {
  const cls = field(f, 'AbilityClass') ?? 0;
  if (cls === 1 || cls === 2 || cls === 5) return NO_DISCIPLINE;
  if (field(f, 'IsDiscipline') === 1) return id;
  const d = field(f, 'DisciplineBelongsTo');
  return d ? (d >>> 10) & 0xfff : NO_DISCIPLINE;
}

const fill = (t: string, v: string | number) => t.replace(/%[sSIiUu]/, String(v));

/** The tree's nodes and rows for the loaded abilities, in the order they are listed (0x620fb020 / 0x620fae40). */
export function statusPassiveGroups(loaded: { id: number; level: number }[], deps: PassiveDeps): PassiveGroup[] {
  const held = new Set(loaded.map((a) => a.id));
  const groups = new Map<number, PassiveGroup>();
  for (const a of loaded) {
    const f = deps.fields(a.id);
    const disc = disciplineOf(a.id, f);
    if (disc === NO_DISCIPLINE) continue;
    let g = groups.get(disc);
    if (!g) {
      const name = deps.name(disc);
      const partial = !held.has(disc);
      const t = deps.str(partial ? STATUS_PASSIVE_STR.partial : STATUS_PASSIVE_STR.full) ?? (partial ? '%s Abilities Partial' : '%s Abilities');
      g = { discipline: disc, name, label: fill(t, name), partial, rows: [] };
      groups.set(disc, g);
    }
    const rank2 = field(f, 'AbilityRank') === 2;
    const lt = deps.str(STATUS_PASSIVE_STR.level) ?? 'Level: %I';
    g.rows.push({ id: a.id, level: a.level, name: deps.name(a.id), levelText: rank2 ? '' : fill(lt, a.level & 0x3ff), rank2 });
  }
  return [...groups.values()];
}
