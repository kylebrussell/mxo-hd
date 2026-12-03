import { describe, expect, it } from 'vitest';
import { RecordBytes } from '../src/character/library';

// docs/PERF.md frame round 26: CharacterLibrary's record bytes.

const loader = () => {
  const reads: number[] = [];
  const load = async (rid: number) => { reads.push(rid); return new Uint8Array(rid & 0xffff).fill(rid & 0xff); };
  return { reads, load };
};

describe('RecordBytes', () => {
  it('shares one read between concurrent callers and while the bytes are recent', async () => {
    const { reads, load } = loader();
    const b = new RecordBytes(load, 1000);
    const [x, y] = await Promise.all([b.read(100), b.read(100)]);
    expect(x).toBe(y);
    expect(await b.read(100)).toBe(x);
    expect(reads).toEqual([100]);
  });

  it('keeps only the most recent bytes up to the budget (oldest first out)', async () => {
    const { reads, load } = loader();
    const b = new RecordBytes(load, 1000);
    for (const rid of [400, 401, 402]) await b.read(rid); // 1203 bytes: 400 goes
    expect(b.stats()).toMatchObject({ mode: 'recent', records: 2, bytes: 803 });
    await b.read(401); // recent: no read, and now the newest
    await b.read(403); // 401 + 403 = 804 kept, 402 goes
    expect(b.stats()).toMatchObject({ records: 2, bytes: 804 });
    expect(reads).toEqual([400, 401, 402, 403]);
  });

  it('a record larger than the budget is still returned, then let go', async () => {
    const { load } = loader();
    const b = new RecordBytes(load, 100);
    const big = await b.read(5000);
    expect(big.length).toBe(5000);
    expect(b.stats()).toMatchObject({ records: 1, bytes: 5000 }); // the newest stays until the next read
    await b.read(10);
    expect(b.stats()).toMatchObject({ records: 1, bytes: 10 });
  });

  it('reuses bytes something else still holds after they left the recent set (no second copy)', async () => {
    const { reads, load } = loader();
    const b = new RecordBytes(load, 50);
    const tex = await b.read(40); // a model keeps this
    await b.read(41); // 40 leaves the recent set
    expect(await b.read(40)).toBe(tex);
    expect(reads).toEqual([40, 41]);
  });

  it('a failed read is not kept', async () => {
    let n = 0;
    const b = new RecordBytes(async () => { if (n++ === 0) throw new Error('net'); return new Uint8Array(3); }, 100);
    await expect(b.read(7)).rejects.toThrow('net');
    expect((await b.read(7)).length).toBe(3);
  });

  it('keepAll (&charbytes=0) keeps every record, as before', async () => {
    const { reads, load } = loader();
    const b = new RecordBytes(load, 10, true);
    for (const rid of [100, 101, 102, 100, 101]) await b.read(rid);
    expect(b.stats()).toEqual({ mode: 'all', records: 3 });
    expect(reads).toEqual([100, 101, 102]);
  });
});
