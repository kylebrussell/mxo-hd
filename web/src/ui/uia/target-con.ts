/**
 * The target window's name colour by relative level (Target.uia Target_Label_Name), as client.dll sets it.
 *
 * ViewTarget::SetTargetObject (viewtarget.cpp, 0x62101410):
 *  - No target object (ebx == 0, 0x62101451): sets Target_Label_Name ([esi + edi*4 + 0x140]) colour (property 0x0d)
 *    to [0x629e5ad4] = Char_Con_WayBelow (0xFF7F7F7F).
 *  - Clear (0x62101ab2): sets it to [0x629e5ac8] = Text_Normal (0xFFFFFFFF).
 *  - Target without CharacterComponent (0x0f null at 0x6210149c, e.g. world object or static vendor): leaves Text_Normal.
 *  - Target with CharacterComponent (0x621014c7..0x621014e2): calls 0x625a81d0 (GetLevelConColor), which reads target
 *    Level ([+0x2f0]) and self Level ([0x629eee08 + 0xa8]), calls 0x6258dfa0(selfLevel, targetLevel) -> tier 0..8,
 *    then maps the tier through 0x6211b140's jump table (0x6211b1a4) into colormap.xml's Char_Con_* entries:
 *      diff <= -5      -> 0 -> Char_Con_Unworthy    (0xFF7F7F7F, grey)
 *      diff == -4, -3  -> 2 -> Char_Con_LotBelow    (0xFF00FF00, green)
 *      diff == -2, -1  -> 3 -> Char_Con_LittleBelow (0xFF4040FF, blue)
 *      diff ==  0      -> 4 -> Char_Con_YourLevel   (0xFFFFFF00, yellow; matches native 06-combat.jpg Melee Dummy)
 *      diff == +1, +2  -> 6 -> Char_Con_LotAbove    (0xFFFF7F00, orange)
 *      diff == +3, +4  -> 7 -> Char_Con_WayAbove    (0xFFFF0000, red)
 *      diff >= +5      -> 8 -> Char_Con_Impossible  (0xFFFF00FF, magenta)
 */

export type ConTier = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** colormap.xml entry for each tier of client.dll's jump table at 0x6211b140 (0..8). */
export const CON_TIER_COLORS: readonly string[] = [
  'Char_Con_Unworthy',    // 0 (0x629e7b30)
  'Char_Con_WayBelow',    // 1 (0x629e7b24, default branch)
  'Char_Con_LotBelow',    // 2 (0x629e7b18)
  'Char_Con_LittleBelow', // 3 (0x629e7b0c)
  'Char_Con_YourLevel',   // 4 (0x629e7b00)
  'Char_Con_LittleAbove', // 5 (0x629e7af4)
  'Char_Con_LotAbove',    // 6 (0x629e7ae8)
  'Char_Con_WayAbove',    // 7 (0x629e7adc)
  'Char_Con_Impossible',  // 8 (0x629e7ad0)
];

/** Exact level-difference -> con tier mapping from client.dll 0x6258dfa0(selfLevel, targetLevel). */
export function conTier(selfLevel: number, targetLevel: number): ConTier {
  const diff = targetLevel - selfLevel;
  if (diff <= -5) return 0;
  if (diff <= -3) return 2;
  if (diff <= -1) return 3;
  if (diff === 0) return 4;
  if (diff <= 2) return 6;
  if (diff <= 4) return 7;
  return 8;
}

/** Colormap.xml key for a con tier (client.dll 0x6211b140). */
export function conColorName(tier: number): string {
  return CON_TIER_COLORS[tier] ?? 'Char_Con_WayBelow';
}

export interface TargetConSubject {
  kind: 'player' | 'npc' | 'object';
  level?: number;
}

/**
 * Colormap.xml key for Target_Label_Name (viewtarget.cpp 0x62101410):
 *  - cleared -> Char_Con_WayBelow (0x6210145a)
 *  - non-character / missing level -> Text_Normal (0x62101ab2 / 0x6210149c)
 *  - character with level -> Char_Con_* from conTier(selfLevel, target.level) (0x621014d3 -> 0x625a81d0)
 */
export function targetNameColor(target: TargetConSubject | null | undefined, selfLevel: number): string {
  if (!target) return 'Char_Con_WayBelow';
  if (target.kind === 'object' || target.level == null) return 'Text_Normal';
  return conColorName(conTier(selfLevel, target.level));
}
