import { describe, expect, it } from 'vitest';
import { AutoIgnore } from '../src/ui/parity/autoignore';

describe('/autoignore (client.dll 0x62253030, 0x62192cb0)', () => {
  it('lists every kind as Allow at first, in the client\'s order', () => {
    expect(new AutoIgnore().run('')).toEqual([
      '/autoignore supports the following commands (followed by current status):',
      'duel (Allow)', 'emote (Allow)', 'joincrew (Allow)', 'joinfaction (Allow)', 'joinmission (Allow)', 'trade (Allow)',
    ]);
  });
  it('toggles a kind (any case) and says its new state', () => {
    const a = new AutoIgnore();
    expect(a.run('Trade')).toEqual(['Trade (Ignore)']);
    expect(a.ignores('trade')).toBe(true);
    expect(a.ignores('duel')).toBe(false);
    expect(a.run('trade')).toEqual(['trade (Allow)']);
    expect(a.ignores('trade')).toBe(false);
  });
  it('all ignores everything and none allows everything, both printed "(Allow)" as the client does', () => {
    const a = new AutoIgnore();
    expect(a.run('all')).toEqual(['all (Allow)']);
    for (const k of ['duel', 'emote', 'joincrew', 'joinfaction', 'joinmission', 'trade'] as const) expect(a.ignores(k)).toBe(true);
    expect(a.run('none')).toEqual(['none (Allow)']);
    expect(a.ignores('emote')).toBe(false);
  });
  it('lists the state for an unknown word', () => {
    const a = new AutoIgnore();
    a.run('duel');
    expect(a.run('bogus')[1]).toBe('duel (Ignore)');
  });
});
