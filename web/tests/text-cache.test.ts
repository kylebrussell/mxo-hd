import { describe, expect, it } from 'vitest';
import { Lru, TEXT_CACHE_MAX, textCacheKey } from '../src/ui/uia/font';

describe('the drawn-text cache (font.ts, nearby list distances)', () => {
  it('keys on everything that changes the pixels', () => {
    const st = { font: 1, color: '#aaa', hAlign: 1, vAlign: 5 };
    const k = textCacheKey(st, 20, 10, 1.5, '12 m');
    expect(textCacheKey(st, 20, 10, 1.5, '12 m')).toBe(k);
    for (const other of [textCacheKey(st, 20, 10, 1.5, '13 m'), textCacheKey({ ...st, color: '#fff' }, 20, 10, 1.5, '12 m'), textCacheKey({ ...st, font: 0 }, 20, 10, 1.5, '12 m'),
      textCacheKey(st, 21, 10, 1.5, '12 m'), textCacheKey(st, 20, 10, 2, '12 m'), textCacheKey({ ...st, shadow: true }, 20, 10, 1.5, '12 m')]) expect(other).not.toBe(k);
  });

  it('keeps at most its size, dropping the least recently used', () => {
    const c = new Lru<number>(3);
    c.put('a', 1); c.put('b', 2); c.put('c', 3);
    expect(c.get('a')).toBe(1); // a is now the most recent
    c.put('d', 4);
    expect(c.get('b')).toBeUndefined();
    expect([c.get('a'), c.get('c'), c.get('d'), c.size]).toEqual([1, 3, 4, 3]);
    expect(TEXT_CACHE_MAX).toBeGreaterThanOrEqual(256);
  });
});
