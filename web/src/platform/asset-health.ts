/**
 * docs/PERF.md "Hosted load": what went wrong reading the game's files from a host, for the page and every worker.
 *
 * - `fallback`: a hosted whole file (record, loose file or extent) couldn't be fetched (404, 5xx, network, wrong size),
 *   so it was read from the raw install's byte ranges instead. The load still works; the host's layout is incomplete.
 * - `failed`: neither the hosted file nor the raw install had it. Something the player should see is missing.
 *
 * Each file is reported once. Workers post to a BroadcastChannel, so the page (play.ts) gets every report: it shows a
 * visible notice on a failure and the e2e checks fail on any report (a broken layout can't pass silently).
 */
export interface AssetEvent { kind: 'fallback' | 'failed'; file: string; error: string }

const CHANNEL = 'mxo-asset-health';
const seen = new Set<string>();
const listeners = new Set<(e: AssetEvent) => void>();
export const assetHealth = { fallbacks: [] as AssetEvent[], failures: [] as AssetEvent[] };

let channel: BroadcastChannel | null = null;
try { channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null; } catch { channel = null; }

function record(e: AssetEvent): boolean {
  const k = e.kind + ' ' + e.file;
  if (seen.has(k)) return false;
  seen.add(k);
  (e.kind === 'failed' ? assetHealth.failures : assetHealth.fallbacks).push(e);
  for (const l of listeners) { try { l(e); } catch { /* a listener's bug isn't the asset's */ } }
  return true;
}
if (channel) channel.onmessage = (m: MessageEvent<AssetEvent>) => { if (m.data?.kind && m.data.file) record(m.data); };

/** Report a fallback or failure (once per file per context; the page also hears the workers'). */
export function reportAsset(kind: AssetEvent['kind'], file: string, error: unknown): void {
  const e: AssetEvent = { kind, file, error: error instanceof Error ? error.message : String(error) };
  if (!record(e)) return;
  console.warn(`[mxo assets] ${kind === 'fallback' ? 'hosted file missing, read from the raw install' : 'could not load'}: ${file} (${e.error})`);
  try { channel?.postMessage(e); } catch { /* closed */ }
}

export function onAssetEvent(f: (e: AssetEvent) => void): () => void { listeners.add(f); return () => listeners.delete(f); }

/**
 * A notice the player sees (not just a log line): the game files that couldn't be loaded, from the host or the raw
 * install. Updated in place as more fail; dismissable.
 */
export function showAssetNotice(): HTMLElement | null {
  if (typeof document === 'undefined' || !assetHealth.failures.length) return null;
  let el = document.getElementById('mxo-asset-notice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'mxo-asset-notice';
    el.setAttribute('role', 'alert');
    el.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:10000;max-width:560px;padding:8px 14px;'
      + 'background:#2a0d0d;color:#ffd7d7;border:1px solid #b44;border-radius:4px;font:13px/1.4 system-ui,sans-serif;cursor:pointer';
    el.title = 'Click to dismiss';
    el.onclick = () => el!.remove();
    document.body.append(el);
  }
  const n = assetHealth.failures.length;
  el.textContent = `${n} game file${n === 1 ? '' : 's'} couldn't be loaded from the server, so parts of the world or the HUD may be missing. `
    + `Reloading may help; if it keeps happening, the server's copy of the game files is incomplete. (First: ${assetHealth.failures[0].file})`;
  return el;
}

/** For tests: forget what was reported. */
export function resetAssetHealth(): void { seen.clear(); assetHealth.fallbacks.length = 0; assetHealth.failures.length = 0; }
