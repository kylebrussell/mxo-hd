/**
 * Chat line colours per channel, as client.dll picks them. The chat view colours a line with the colormap entry named in
 * a static table of eight wide strings (0x629e2430, 12 bytes each, filled by the static initialiser 0x627c5fe0 from the
 * name globals 0x629e23d0..0x629e2424) indexed by the line's channel (0x62068fbe: `[channel * 12 + 0x629e2430]`, then
 * the colormap's name lookup 0x62430770). The channel indices are the chat manager's (its channel builder 0x6224bae0:
 * Area 0, Crew 2, Faction 3, Team 5, System 7):
 *   0 Text_Chat_Area, 1 Text_Chat_Directed_Matrix (tells), 2 Text_Chat_Crew, 3 Text_Chat_Faction,
 *   4 Text_Chat_Faction_Broadcast, 5 Text_Mission_Team, 6 Text_Chat_Admin, 7 Text_Chat_System.
 * So team chat uses Text_Mission_Team (colormap.xml: string_id 0x010003E0 "Team", 0xFFC040C0); the install has no
 * Text_Chat_Team entry. The colormap's string_ids are the channels' names (0x010003dd "Area" ... 0x010003e3 "Admin").
 */
export const STOCK_CHAT_COLORS = [
  'Text_Chat_Area', 'Text_Chat_Directed_Matrix', 'Text_Chat_Crew', 'Text_Chat_Faction',
  'Text_Chat_Faction_Broadcast', 'Text_Mission_Team', 'Text_Chat_Admin', 'Text_Chat_System',
] as const;

/** The web's chat channels -> the colormap entry their lines use (the stock table where the channel is one of its). */
export const CHAT_CHANNEL_COLORS: Record<string, string> = {
  area: STOCK_CHAT_COLORS[0], tell: STOCK_CHAT_COLORS[1], crew: STOCK_CHAT_COLORS[2], faction: STOCK_CHAT_COLORS[3],
  team: STOCK_CHAT_COLORS[5], system: STOCK_CHAT_COLORS[7],
  // web-only kinds and System-pane subtypes (viewchatsystem.cpp 0x6206879d..0x62068c74)
  emote: 'Text_Chat_Area', broadcast: 'Text_Chat_System_Important', modal: 'Text_Chat_System_Important', self: 'Text_Chat_Self',
  important: 'Text_Chat_System_Important', loot: 'Text_Chat_System_Loot', ability: 'Text_Chat_System_Ability',
  combat: 'Text_Chat_System_Combat', combat_hit: 'Text_Chat_System_Combat_Dmg_Other',
  combat_got: 'Text_Chat_System_Combat_Dmg_Self', combat_miss: 'Text_Chat_System_Combat_Miss',
};
