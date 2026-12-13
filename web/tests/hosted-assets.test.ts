import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpRangeFS } from '../src/vfs';
import { installSource } from '../src/world/world';

afterEach(() => vi.unstubAllGlobals());

describe('hosted loading', () => {
  it('shares one decoded index with workers and still reads the packs by byte range', async () => {
    vi.stubGlobal('location', new URL('https://play.example/'));
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(new Uint8Array([4, 2, 3, 6, 7]),
        { headers: { 'Content-Length': '3', 'Content-Encoding': 'gzip' } }))
      .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Length': '12' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([10, 11]), { status: 206 }));
    vi.stubGlobal('fetch', fetch);
    const fs = await HttpRangeFS.hosted();
    const source = structuredClone(installSource(fs));
    if (source?.kind !== 'http') throw new Error('Expected a hosted worker source');
    expect(source.base).toBe('https://play.example/install/');
    const worker = new HttpRangeFS(source.base, undefined, undefined, undefined, source.indexBlob);
    const head = await worker.open('rezmap.ltb');
    expect(head.size).toBe(5);
    expect([...await head.read(0, 3)]).toEqual([4, 2, 3]);
    const copy = await (await fs.open('rezmap.ltb')).read(0, 5);
    copy.fill(0);
    expect([...await (await worker.open('rezmap.ltb')).read(0, 5)]).toEqual([4, 2, 3, 6, 7]);
    expect(fetch.mock.calls).toEqual([['/install/rezmap.ltb']]);
    const pack = await worker.open('packmaps/source.pkb');
    expect([...await pack.read(5, 2)]).toEqual([10, 11]);
    expect(fetch.mock.calls[2]).toEqual(['https://play.example/install/packmaps/source.pkb',
      { headers: { Range: 'bytes=5-6' } }]);
  });

  it.each([404, 206, 200])('rejects missing, partial and empty indexes (status %s)', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(status === 200 ? '' : 'partial', { status })));
    await expect(HttpRangeFS.hosted()).rejects.toThrow(/index/);
  });
});
