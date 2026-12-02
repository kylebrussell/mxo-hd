import { afterEach, describe, expect, it } from 'vitest';
import { GOB_TABLES_KEY, gobTables, packGobTables, setGobTablesProvider, unpackGobTables, type GobTables } from '../src/ui/install/gob-tables';
import { createHandler } from '../src/workers/handler';
import { MemoryFS } from '../src/vfs';
import type { DerivedStore } from '../src/cache/opfs';

/** docs/PERF.md "Laptop load": the GOB's field tables built once in an asset worker and shared. */
const tables: GobTables = { info: [{ info: 4, icon: 8, more: -1 }, { info: -1, icon: -1, more: -1, price: 12, range: 125 }], model: [new Int32Array([0, -1, 16]), new Int32Array(0)] };

afterEach(() => setGobTablesProvider(null));

describe('GOB tables', () => {
  it('round-trip packed', () => {
    const d = unpackGobTables(packGobTables(tables));
    expect(d.info).toEqual(tables.info);
    expect(d.model.map((m) => [...m])).toEqual([[0, -1, 16], []]);
    expect(d.model[0]).toBeInstanceOf(Int32Array);
  });

  it('asks the provider once per install and shares the result; null without one', async () => {
    const store = {} as any;
    expect(await gobTables(store)).toBeNull();
    let calls = 0;
    setGobTablesProvider(async () => { calls++; return tables; });
    const [a, b] = await Promise.all([gobTables(store), gobTables(store)]);
    expect(a).toBe(b);
    expect(calls).toBe(1);
  });

  it('a worker serves the cached entry without opening the install', async () => {
    const m = new Map<string, Uint8Array>([[GOB_TABLES_KEY, packGobTables(tables)]]);
    const cache: DerivedStore = { get: async (k) => m.get(k)?.slice() ?? null, put: async (k, b) => { m.set(k, b); } };
    const h = await createHandler({ fs: new MemoryFS(), supportsBC: true, cache, lazy: true });
    const r = await h.run({ type: 'gobTables' });
    expect(r.result.type === 'blob' && unpackGobTables(r.result.bytes!).info).toEqual(tables.info);
    expect(() => h.ctx).toThrow();
  });
});
