/**
 * PARITY-GAPS #19: with the stock HUD the bottom-right corner belongs to the lag meter (LagMeter.uia) and the
 * Options tab (Tabs.uia), and the space above the chat window to its Chat / Buddy buttons; the native screens
 * (mxo-compare 01, 04, 06) show nothing else there. The web's own launchers (Readability, Hotbars, HUD Layout) and
 * its chat tools (Copy chat, the custom chat tab) sat on those widgets. With the stock HUD they now live in the Options
 * window that the Options tab opens; the floating launchers stay for the CSS HUD.
 */
export const CORNER_LAUNCHERS = ['.mxo-readability-launch', '.mxo-hotbar-launch', '.hud-layout-launch'] as const;

/** Opens one of the web's panels through its (hidden) launcher, as a click on it would. */
export function openLauncher(selector: (typeof CORNER_LAUNCHERS)[number], doc: Pick<Document, 'querySelector'> = document): boolean {
  const el = doc.querySelector<HTMLElement>(selector);
  if (!el) return false;
  el.click();
  return true;
}
