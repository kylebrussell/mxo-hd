/**
 * The player window's (Player.uia) health and Inner Strength text, as client.dll's ViewPlayer
 * (\matrixstaging\game\src\client\ui\viewplayer.cpp) writes it.
 *
 * The numbers over the bars: Player_Label_Health and Player_Label_InnerStrength show only while the client option
 * `PlayerProgressBarText` is on. client.dll registers it at 0x627c8fa0 with the default 0 (`push 0` beside the name,
 * the same slot that gives PlayerFaceCamY its 72). ViewPlayer's setter 0x620e84c0 shows both labels (widget vtable
 * +0x8c, flags |= 1) when it is on and hides them (+0x90, flags &= ~1) when it is off; it runs at layout load
 * (0x620ead2e, `cmp [cvar value], 0; setne`) and from the option's change callback 0x620e8670. No other code shows
 * them: there is no hover rule. The same setter turns the experience bar's "%i/%i" text on (+0x500 at 0x62457b96).
 *
 * With the option on, 0x620ea190 writes "IS %I / %I" (string 0x600000f0, current and maximum) into the Inner
 * Strength label. No ViewPlayer code writes the health label (its layout text is " "); the web shows "HP %I / %I"
 * (0x600000ee, the client's own health tooltip line) there so the option shows both numbers.
 *
 * The tooltips: 0x620e9750 gives Player_Image_Health_BG the title "Health" (0x010003c5) and "HP %I / %I"; the Inner
 * Strength update gives Player_Image_InnerStrength_BG "Inner Strength" (0xb2000058) and "IS %I / %I" (0x620e9a58).
 */

export const PLAYER_PROGRESS_BAR_TEXT_DEFAULT = false;

export const VITALS_STRINGS = {
  healthTitle: 0x010003c5, // "Health"
  health: 0x600000ee, // "HP %I / %I"
  innerStrengthTitle: 0xb2000058, // "Inner Strength"
  innerStrength: 0x600000f0, // "IS %I / %I"
} as const;

export interface VitalsText {
  /** The labels over the bars (null: hidden, as the client hides them with the option off). */
  healthLabel: string | null;
  innerStrengthLabel: string | null;
  /** Tooltips on the bars' backgrounds: title, newline, value line. */
  healthTip: string;
  innerStrengthTip: string;
}

type Str = (id: number, ...args: (string | number)[]) => string | undefined;

export function vitalsText(str: Str, v: { health: number; maxHealth: number; is: number; isMax: number }, barText: boolean): VitalsText {
  const hp = str(VITALS_STRINGS.health, v.health, v.maxHealth) ?? `HP ${v.health} / ${v.maxHealth}`;
  const is = str(VITALS_STRINGS.innerStrength, v.is, v.isMax) ?? `IS ${v.is} / ${v.isMax}`;
  return {
    healthLabel: barText && v.maxHealth ? hp : null,
    innerStrengthLabel: barText && v.isMax ? is : null,
    healthTip: (str(VITALS_STRINGS.healthTitle) ?? 'Health') + '\n' + hp,
    innerStrengthTip: (str(VITALS_STRINGS.innerStrengthTitle) ?? 'Inner Strength') + '\n' + is,
  };
}
