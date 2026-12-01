/**
 * The text colours stock windows give buddy, team and trade names, as client.dll picks them. The install's colormap.xml
 * has no Text_Chat_Team entry (team chat uses Text_Mission_Team, ./chat-colors.ts), and none of these windows uses it.
 * Colour names are colormap.xml entries (static wide strings the client looks up by name, vtable +0xbc on a list item's
 * text, slot 0x0d); a literal ARGB is set with vtable +0xb8.
 *
 * Buddy list (Chat_BuddyList.uia; colouring 0x6205f970): each tree leaf whose text is the handle gets
 *   ignored (the ignore set 0x629ee290, 0x62247140) -> literal 0xFFFF6060, else by the buddy's status
 *   (0x62247160: the entry's +0x1c) 1 Player_Status_Online, 2 _Idle, 3 _Away, 4 Player_Status_Online_Matrix,
 *   5 _Idle_Matrix, 6 _Away_Matrix, anything else Player_Status_Offline (jump table 0x6205fb44).
 * The server's 80 de (came online) sets status 4 (0x6217a546 `push 4`) and 80 df (went offline) status 7
 * (0x6217a5c0 `push 7`), so an online buddy is Player_Status_Online_Matrix and an offline one Player_Status_Offline.
 *
 * Team windows (MiniTeam.uia member rows 0x620d0e50 / 0x620d0f60; MissionTeam.uia 0x620db740 / 0x620dc050): the name
 * is Text_Normal; Char_State_Dead when the member is dead, Char_State_Zoned when they are in another district.
 *
 * Trade window (Trading_Label_Other_Accept; 0x621079c0 / 0x62107940): the other side accepted -> Text_Normal and
 * string 0x600000b3 "Accepted"; not (yet) accepted -> Text_Disabled and 0x600000ae "Considering".
 *
 * Compile window (WC_Result_Announce; 0x62082bb0): the client sets only the text, 0x5e0000af "SUCCESS" or 0xaa00007c
 * "FAILED", and never a colour, so the label keeps its layout style.
 */

/** A colormap entry name, or a literal colour (ARGB) where the client sets one. */
export type StockColor = { name: string } | { argb: number };

/** Literal ARGB the buddy list gives an ignored handle (0x6205fa28 `push 0xffff6060`). */
export const BUDDY_IGNORED_ARGB = 0xffff6060;

/** Buddy status values (client.dll's buddy entry +0x1c) and the colormap entry each is drawn in. */
export const BUDDY_STATUS_COLORS: Record<number, string> = {
  1: 'Player_Status_Online', 2: 'Player_Status_Idle', 3: 'Player_Status_Away',
  4: 'Player_Status_Online_Matrix', 5: 'Player_Status_Idle_Matrix', 6: 'Player_Status_Away_Matrix',
};
/** The status 80 de (came online) gives a buddy. */
export const BUDDY_ONLINE_STATUS = 4;
/** The status 80 df (went offline) gives a buddy. */
export const BUDDY_OFFLINE_STATUS = 7;

/** A buddy row's colour: ignored first, else its status (online = 80 de's status 4). */
export function buddyColor(online: boolean, ignored = false): StockColor {
  if (ignored) return { argb: BUDDY_IGNORED_ARGB };
  return { name: BUDDY_STATUS_COLORS[online ? BUDDY_ONLINE_STATUS : BUDDY_OFFLINE_STATUS] ?? 'Player_Status_Offline' };
}

/** A team member's name colour (MiniTeam and MissionTeam). */
export function teamMemberColor(member: { dead?: boolean; zoned?: boolean } = {}): string {
  return member.dead ? 'Char_State_Dead' : member.zoned ? 'Char_State_Zoned' : 'Text_Normal';
}

/** The trade window's other-side accept label. */
export function tradeOtherAccept(accepted: boolean): { stringId: number; text: string; color: string } {
  return accepted ? { stringId: 0x600000b3, text: 'Accepted', color: 'Text_Normal' } : { stringId: 0x600000ae, text: 'Considering', color: 'Text_Disabled' };
}

/** The compile window's result announcement (text only: the label keeps its layout colour). */
export function compileAnnounce(success: boolean): { stringId: number; text: string } {
  return success ? { stringId: 0x5e0000af, text: 'SUCCESS' } : { stringId: 0xaa00007c, text: 'FAILED' };
}

