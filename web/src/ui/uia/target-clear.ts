/**
 * Whether the target window (Target.uia) shows with nothing targeted. client.dll registers the option
 * `TargetDontShowWhenClear` at 0x627db770 with the default 1 (its value at 0x629edc54). The target-change handler
 * 0x622364c0 gets the target view (view manager [0x629e05bc], id 0x22). With a target it calls the view's
 * vtable +0xc(1), which shows it; with none it calls +0xc(0), which hides it, only when the option is on
 * (0x62236629: `cmp [0x629edc54], 0; je`). The native window is gone with nothing targeted (mxo-compare
 * 01-mara-street) and back with a target (06-combat).
 */
export const TARGET_DONT_SHOW_WHEN_CLEAR = true;

export function targetWindowShown(hasTarget: boolean, dontShowWhenClear = TARGET_DONT_SHOW_WHEN_CLEAR): boolean {
  return hasTarget || !dontShowWhenClear;
}
