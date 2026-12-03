/**
 * docs/PERF.md "Laptop load": the GOB's attribute tables (the ~44 MB section at attrsAt) reduced to what the page uses:
 * per table, the Info field offsets (HUD names, icons, prices: gob.ts parseInfoFields) and the Model field offsets
 * (door and prop models: world/objects.ts parseModelFields). Each consumer used to read and walk the whole section on
 * the main thread. Now an asset worker builds both once (`gobTables` job, kept as a derived-cache entry, prebuilt for a
 * host) and the page gets the small result; a consumer falls back to parsing itself when no worker is set up.
 */
import type { AssetStore } from '../../assets';
import type { InfoFields } from './gob';
import { decodeValue, encodeValue } from '../../cache/value-pack';

export interface GobTables { info: InfoFields[]; model: Int32Array[] }

/** v3: bump when parseInfoFields or parseModelFields change what they extract (+InvItem/GOCategoryID). */
export const GOB_TABLES_KEY = 'gob-tables-v3';

export const packGobTables = (t: GobTables): Uint8Array => encodeValue(t);
export const unpackGobTables = (b: Uint8Array): GobTables => decodeValue<GobTables>(b);

let provider: (() => Promise<GobTables | null>) | null = null;
const perStore = new WeakMap<AssetStore, Promise<GobTables | null>>();

/** Where the tables come from (play.ts: the install's asset worker pool); null: every consumer parses for itself. */
export function setGobTablesProvider(p: (() => Promise<GobTables | null>) | null): void { provider = p; }

/** The tables for this install, asked for once and shared; null when there's no provider or it failed. */
export function gobTables(store: AssetStore): Promise<GobTables | null> {
  if (!provider) return Promise.resolve(null);
  let p = perStore.get(store);
  if (!p) { p = provider().catch(() => null); perStore.set(store, p); }
  return p;
}
