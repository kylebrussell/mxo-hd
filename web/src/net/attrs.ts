/**
 * Attribute updates in protocol 03 view lists, for the HUD's vitals and target window. View updates carry no lengths,
 * so (as protocol.ts's movement search does) this finds `<view u16> <part>` followed by group masks whose set bits
 * are all in the object's update table, and checks the values decode. Stage 4 replaces the search with full per-object
 * schema parsing; the tables here are the same data (mxo-hd, read-only reference):
 *
 * - **Own view** (view 2, part 02): Object12.setSelfViewAttributes (CR2), 48 attributes.
 * - **Another player** (part 02): Object12 AddAttribute's second index, 36 attributes.
 * - **NPC** (part 04): AttributeClass3827 (NPC_BASE, goid 599) AddAttribute's second index, 47 attributes.
 *
 * Group masks (PlayerViewAttributes.Build): one byte per 7 attributes, bit i = attribute group*7+i, 0x80 = another
 * group follows; each mask is followed by its group's set values in index order, at their definition widths.
 */

export interface AttrDef { name: string; width: number }
const t = (s: string): AttrDef[] => s.trim().split(/\s+/).map((x) => { const [name, w] = x.split(':'); return { name, width: Number(w) }; });

export const SELF_VIEW_ATTRS = t(`
  UseRSIDescription:1 TitleAbility:4 SelectionRangeDebuff:4 RippleMagnitude:1 RepelDistance:4 RealLastName:32 RealFirstName:32
  RSIDescription:15 OrganizationID:1 NoiseLevel:1 MovementScale:4 MissionTypeFlags:1 MissionTeamID:4 MissionKey:4
  MaxHealth:2 Level:1 JumpPeakHeight:4 JumpFlags:2 JumpEndTime:4 JumpDestination:24 IsDuelDeath:1
  IsDead:1 InteractionFlags:4 InnerStrengthMax:2 InnerStrengthCommitted:2 InnerStrengthAvailable:2 HeavyLuggableID:4 Health:2
  FollowingPath:1 FactionID:4 EvadeShieldHealth:1 EquippedItemID:4 EffectID:4 EffectCounter:1 EffectCommand:4
  DuelID:4 DissemblingType:2 Description:4 DeathPenalty:4 CurCombatExclusiveAbility:4 CrewID:4 ConquestPoints:4
  ConditionStateFlags:4 CombatantMode:1 CancelAbilityCounter:1 CancelAbility:4 AbandonedState:1 AFK:1`);

export const PLAYER_VIEW_ATTRS = t(`
  UseRSIDescription:1 TitleAbility:4 RepelDistance:4 RSIDescription:15 OrganizationID:1 MovementScale:4 MissionTeamID:4
  MissionKey:4 MaxHealth:2 Level:1 JumpPeakHeight:4 JumpFlags:2 JumpEndTime:4 JumpDestination:24
  IsDuelDeath:1 IsDead:1 InteractionFlags:4 HeavyLuggableID:4 Health:2 FollowingPath:1 FactionID:4
  EvadeShieldHealth:1 EquippedItemID:4 EffectID:4 EffectCounter:1 EffectCommand:4 DuelID:4 DissemblingType:2
  Description:4 CrewID:4 ConditionStateFlags:4 CombatantMode:1 CancelAbilityCounter:1 CancelAbility:4 AbandonedState:1
  AFK:1`);

export const NPC_VIEW_ATTRS = t(`
  UseRSIDescription:1 UseCount:1 TitleAbility:4 TalkDefaultable:1 TalkActiveTracker:1 TakerActiveTracker:1 StopFollowActiveTracker:1
  SpawnFX:4 RelevancyFlags:1 RSIDescription:15 PutActiveTracker:1 ProneState:4 OrganizationID:1 NPCRank:1
  MovementScale:4 MissionKey:4 MaxHealth:2 MasterCharacterID:4 Level:1 JumpPeakHeight:4 JumpFlags:2
  JumpEndTime:4 JumpDestination:24 IsFriendly:1 IsEscortable:1 IsEnemy:1 IsDead:1 Health:2
  GuardType:1 GiverActiveTracker:1 FollowActiveTracker:1 FactionID:4 EvadeShieldHealth:1 EquippedItemID:4 EffectID:4
  EffectCounter:1 EffectCommand:4 DuelID:4 DontAttack:1 DissemblingType:2 Description:4 CurrentStateContainer:4
  CurrentState:4 ConditionStateFlags:4 CombatantMode:1 CancelAbilityCounter:1 CancelAbility:4`);

export type AttrValues = Map<string, Uint8Array>;

/** Reads group masks and values at `at`. Returns null if a set bit is outside the table or the values overrun. */
export function readAttributeGroups(b: Uint8Array, at: number, table: AttrDef[]): { values: AttrValues; end: number } | null {
  const values: AttrValues = new Map();
  let o = at;
  for (let group = 0; ; group++) {
    if (o >= b.length) return null;
    const mask = b[o++];
    for (let bit = 0; bit < 7; bit++) {
      if (!(mask & (1 << bit))) continue;
      const def = table[group * 7 + bit];
      if (!def || o + def.width > b.length) return null;
      values.set(def.name, b.subarray(o, o + def.width));
      o += def.width;
    }
    if (!(mask & 0x80)) break;
    if (group > 10) return null;
  }
  return values.size ? { values, end: o } : null;
}

export interface AttrUpdate { view: number; offset: number; end: number; values: AttrValues }

/**
 * Finds attribute updates for `view` (update part `part`: 02 players, 04 NPCs) in a 03 list. A match needs every
 * set bit in the table; `check` can reject implausible values (e.g. health above any max).
 */
export function findAttributeUpdates(section: Uint8Array, view: number, part: number, table: AttrDef[], check?: (v: AttrValues) => boolean): AttrUpdate[] {
  const out: AttrUpdate[] = [];
  const lo = view & 0xff, hi = view >> 8;
  for (let i = 0; i + 4 <= section.length; i++) {
    if (section[i] !== lo || section[i + 1] !== hi || section[i + 2] !== part) continue;
    const r = readAttributeGroups(section, i + 3, table);
    if (!r || (check && !check(r.values))) continue;
    out.push({ view, offset: i, end: r.end, values: r.values });
    i = r.end - 1;
  }
  return out;
}

/** View deletes in a 03 list (WireFormat): `01 00 01 <count u16> <view u16>…`. */
export function findViewDeletes(section: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i + 7 <= section.length; i++) {
    if (section[i] !== 0x01 || section[i + 1] !== 0x00 || section[i + 2] !== 0x01) continue;
    const n = section[i + 3] | (section[i + 4] << 8);
    if (n < 1 || n > 64 || i + 5 + n * 2 > section.length) continue;
    for (let k = 0; k < n; k++) out.push(section[i + 5 + k * 2] | (section[i + 6 + k * 2] << 8));
    i += 4 + n * 2;
  }
  return out;
}

/** Unsigned little-endian value of an attribute (1, 2 or 4 bytes). */
export function attrUint(v: Uint8Array | undefined): number | undefined {
  if (!v || !v.length || v.length > 4) return undefined;
  let n = 0;
  for (let i = v.length - 1; i >= 0; i--) n = n * 256 + v[i];
  return n;
}

/** NUL-padded text attribute (CharacterName, RealFirstName…). */
export function attrText(v: Uint8Array | undefined): string | undefined {
  if (!v) return undefined;
  let s = '';
  for (const c of v) { if (!c) break; s += String.fromCharCode(c); }
  return s;
}

/** The same from the proxy's creation `attrs` (name → hex). */
export function hexAttrUint(hex: string | undefined): number | undefined {
  if (!hex || hex.length > 8 || hex.length % 2) return undefined;
  let n = 0;
  for (let i = hex.length - 2; i >= 0; i -= 2) n = n * 256 + parseInt(hex.substr(i, 2), 16);
  return n;
}
export function hexAttrText(hex: string | undefined): string | undefined {
  if (!hex) return undefined;
  let s = '';
  for (let i = 0; i + 2 <= hex.length; i += 2) { const c = parseInt(hex.substr(i, 2), 16); if (!c) break; s += String.fromCharCode(c); }
  return s;
}
