import { describe, expect, it } from 'vitest';
import {
  activeChatTab, chatStream, chatTimestamp, healAmount, readableColor, ReadabilityStore,
  sanitizeReadability, showCombatText, showPlate,
} from '../src/ui/readability-prefs';

describe('readability preferences', () => {
  it('bounds dimensions and defaults partial persisted state', () => {
    const prefs = sanitizeReadability({ plates: { distance: 590 }, chat: { size: 3 },
      combat: { enabled: false, size: Infinity }, textScale: 2 } as never);
    expect(prefs.plates).toMatchObject({ distance: 120, friendly: true, hostile: true, npc: true });
    expect(prefs.chat.size).toBe(9);
    expect(prefs.combat.size).toBe(20);
    expect(prefs.textScale).toBe(1.6);
    expect(showCombatText(prefs.combat, 'heal')).toBe(false);
  });

  it('keeps valid named stream tabs with an active preference across reloads', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); } };
    const store = new ReadabilityStore(storage);
    store.set({ chat: { ...store.prefs.chat, active: 'Party', timestamps: false, tabs: [
      { name: ' Party ', streams: ['team', 'tell', 'team', 'unknown'] },
      { name: 'party', streams: ['system'] },
      { name: 'All', streams: ['area'] },
      { name: 'Empty', streams: [] },
    ] } });
    const reloaded = new ReadabilityStore(storage);
    expect(reloaded.prefs.chat.tabs).toEqual([{ name: 'Party', streams: ['team', 'tell'] }]);
    expect(activeChatTab(reloaded.prefs.chat)?.streams).toEqual(['team', 'tell']);
    expect(chatTimestamp(20, reloaded.prefs.chat.timestamps)).toBe('');
    expect(chatTimestamp(20, true)).toMatch(/^\d\d:\d\d $/);
    reloaded.set({ chat: { ...reloaded.prefs.chat, tabs: [] } });
    expect(reloaded.prefs.chat.active).toBe('');
  });

  it('groups alternate chat channels with their published streams', () => {
    expect(['emote', 'modal', 'self', 'ability', 'crew'].map(chatStream))
      .toEqual(['area', 'broadcast', 'system', 'ability', 'crew']);
  });

  it('filters floating text per category without changing other categories', () => {
    const store = new ReadabilityStore();
    const combat = store.prefs.combat;
    store.set({ combat: { ...combat, show: { ...combat.show, incoming: false, miss: false } } });
    expect(showCombatText(store.prefs.combat, 'incoming')).toBe(false);
    expect(showCombatText(store.prefs.combat, 'miss')).toBe(false);
    expect(showCombatText(store.prefs.combat, 'outgoing')).toBe(true);
    expect(showCombatText(store.prefs.combat, 'xp')).toBe(true);
    expect(healAmount(300, 345)).toBe(45);
    expect(healAmount(345, 300)).toBe(0);
    expect(healAmount(300, 300)).toBe(0);
    expect(healAmount(undefined, 345)).toBe(0);
    expect(healAmount(0, 345)).toBe(0);
  });

  it('filters NPCs and relations independently and distinguishes palette colors', () => {
    const p = sanitizeReadability().plates;
    expect(showPlate({ ...p, npc: false }, true, 'friendly')).toBe(false);
    expect(showPlate({ ...p, hostile: false }, false, 'hostile')).toBe(false);
    expect(showPlate({ ...p, friendly: false }, false, 'neutral')).toBe(true);
    expect(showPlate({ ...p, friendly: false }, false, 'friendly')).toBe(false);
    expect(new Set([readableColor('friendly'), readableColor('neutral'), readableColor('hostile', -3),
      readableColor('hostile'), readableColor('hostile', 3)]).size).toBe(5);
  });
});
