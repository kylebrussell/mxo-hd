/**
 * What a ToolBar.uia slot shows, as client.dll's toolbar view (\matrixstaging\game\src\client\ui\viewtoolbar.cpp)
 * sets it. Each slot is seven members 0x1c apart from view + 0xd0: Button_Item (+0), Image_Icon (+4), a widget the
 * view makes itself (+8), Image_IconStatic (+0xc), Image_Number (+0x10), Image_Number_Red (+0x14) and the cooldown
 * text it makes (+0x18). The member names come from the layout lookups at 0x62104ffc onwards.
 *
 * - Setup (0x621064c7 loop, every slot of both rows): Image_IconStatic gets flags &= ~3 (hidden, vtable +0x98), and
 *   Image_Number gets flags |= 1 (shown).
 * - Empty slot (0x621048da, no ability in it): Button_Item gets flags &= ~0x13 (hidden) and its icon is cleared;
 *   Image_IconStatic is not touched, so it stays hidden. Only the toolbar strip and the slot number are left: the
 *   native bar shows its empty slots that way.
 * - Slot with an ability (0x621043f7): Button_Item gets flags |= 0x13 (shown). Image_IconStatic (the animated
 *   static) is shown only for ability state 2 (0x62104872 -> 0x621048b3) and hidden for states 0, 1 and 3
 *   (-> 0x621047e3). The web doesn't track that state, so the static stays hidden.
 */
export interface SlotParts { button: boolean; iconStatic: boolean }

export function toolbarSlot(hasAbility: boolean): SlotParts {
  return { button: hasAbility, iconStatic: false };
}
