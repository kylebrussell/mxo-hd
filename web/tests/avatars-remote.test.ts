import { describe, expect, it } from 'vitest';
import { AvatarsRemote, applyAvatarOps, PLACE_STRIDE, type AvatarBatch, type AvatarReply, type AvatarsTarget } from '../src/game/avatars-remote';
import type { AvatarCharacter, AvatarSource, V3 } from '../src/game/avatars';
import type { AssetStore } from '../src/assets';
import { WorkerBackend } from '../src/render/worker-backend';
import { SettingsStore } from '../src/render/settings';
import type { FromWorker, ToWorker } from '../src/render/worker-protocol';

/** docs/RENDER-WORKER.md step 3a: the page's avatars against a stand-in for the worker's Avatars. */
const NPC_RSI = new Uint8Array([0x34, 0x12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // .moa 0x1234
const NPC_RSI_2 = new Uint8Array([0x35, 0x12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

/** Records what the worker's Avatars was asked, in order; clips resolve as `clips` says and fire one event. */
function fakeTarget(clips: Record<string, boolean> = {}) {
  const calls: unknown[][] = [];
  const chars = new Set<number>();
  const t: AvatarsTarget = {
    lod: true,
    set: (id: number, s: AvatarSource) => { calls.push(['set', id, s.kind, s.rsi?.[0] ?? null]); chars.add(id); },
    remove: (id: number) => { calls.push(['remove', id]); chars.delete(id); },
    clear: () => { calls.push(['clear']); chars.clear(); },
    setHidden: (id: number, h: boolean) => { calls.push(['hidden', id, h]); },
    prune: () => { calls.push(['prune']); return { models: 2, textures: 3 }; },
    prefetchClip: (id: number, clip: string) => { calls.push(['prefetch', id, clip]); },
    place: (id: number, p: V3, yaw: number, at?: number) => { calls.push(['place', id, ...p, yaw, at]); },
    character: (id: number): AvatarCharacter | undefined => (chars.has(id) ? {
      play: async (name, o) => { calls.push(['play', id, name, o?.loop ?? false]); o?.onEvent?.({ text: 'mc hit_mf' }); return clips[name] ?? false; },
      stopClip: () => { calls.push(['stop', id]); },
    } : undefined),
  };
  return { t, calls };
}

function setup(clips?: Record<string, boolean>) {
  const batches: AvatarBatch[] = [];
  const replies: AvatarReply[] = [];
  const settles: number[] = [];
  const r = new AvatarsRemote({} as AssetStore, (b) => batches.push(b), async () => { settles.push(batches.length); });
  const { t, calls } = fakeTarget(clips);
  const logs: string[] = [];
  /** delivers what the page sent to the worker's avatars, and the worker's answers back */
  const pump = async () => {
    for (const b of batches.splice(0)) applyAvatarOps(t, b, (m) => replies.push(m), (s) => logs.push(s));
    await Promise.resolve(); await Promise.resolve();
    for (const m of replies.splice(0)) r.receive(m);
  };
  return { r, batches, calls, pump, settles, logs };
}
const tick = () => new Promise<void>((ok) => queueMicrotask(ok));

describe('avatars drawn in the render worker (page side)', () => {
  it('sends the calls in order at the end of the task, and the frame\'s placements packed after them', async () => {
    const { r, batches, calls, pump } = setup();
    r.set(7, { kind: 'npc', rsi: NPC_RSI, name: 'Agent' });
    r.set(7, { kind: 'npc', rsi: NPC_RSI, name: 'Agent Smith' }); // same look: nothing to send
    r.setHidden(7, true);
    r.setHidden(7, true); // unchanged: nothing to send
    expect(batches.length).toBe(0);
    await tick();
    expect(batches.length).toBe(1);
    expect(batches[0].ops.map((o) => o.o)).toEqual(['set', 'hidden']);
    r.place(7, [100, 95, -20], 1.5, 1234);
    r.place(99, [0, 0, 0], 0, 1); // unknown entity: not sent (as Avatars ignores it)
    r.update(0.016, [0, 0, 0], null);
    expect(batches[1].ops).toEqual([]);
    expect([...batches[1].places]).toEqual([7, 100, 95, -20, 1.5, 1234]);
    expect(batches[1].places.length % PLACE_STRIDE).toBe(0);
    await pump();
    expect(calls).toEqual([['set', 7, 'npc', 0x34], ['hidden', 7, true], ['place', 7, 100, 95, -20, 1.5, 1234]]);
  });

  it('knows a character once the worker has loaded it: info, head height, feet; a failure keeps the marker\'s height', async () => {
    const { r } = setup();
    r.set(7, { kind: 'npc', rsi: NPC_RSI, name: 'Agent' });
    r.place(7, [100, 195, 0], 0);
    expect(r.character(7)).toBeUndefined(); // still loading
    expect(r.headTop(7)).toBe(100 + 180);
    r.receive({ type: 'avatarFacts', id: 7, facts: { key: 'moa:1234', model: 'agent.moa', height: 190.04, groundOffset: 3.456, failed: null } });
    expect(r.character(7)).toBeDefined();
    expect(r.headTop(7)).toBeCloseTo(100 + 190.04);
    const i = r.info(7)!;
    expect([i.avatar, i.model, i.look, i.height, i.groundOffset, i.feet]).toEqual([true, 'agent.moa', 'moa:1234', 190, 3.46, [100, 100, 0]]);
    // the look changes: the old answer is stale, a failure for the new one is kept and reported
    r.set(7, { kind: 'npc', rsi: NPC_RSI_2 });
    expect(r.character(7)).toBeUndefined();
    r.receive({ type: 'avatarFacts', id: 7, facts: { key: 'moa:1234', model: 'agent.moa', height: 190, groundOffset: 0, failed: null } });
    expect(r.info(7)!.avatar).toBe(false);
    r.receive({ type: 'avatarFacts', id: 7, facts: { key: 'moa:1235', model: null, height: null, groundOffset: null, failed: 'not in the install' } });
    expect([r.info(7)!.avatar, r.info(7)!.failed, r.headTop(7), r.character(7)]).toEqual([false, 'not in the install', 280, undefined]);
    expect([...r.failures]).toEqual([['moa:1235', 'not in the install']]);
  });

  it('plays clips in the worker: the result and the .ana events come back to the caller', async () => {
    const { r, calls, pump } = setup({ Combat_Punch: true });
    r.set(7, { kind: 'npc', rsi: NPC_RSI });
    await pump();
    r.receive({ type: 'avatarFacts', id: 7, facts: { key: 'moa:1234', model: 'm', height: 180, groundOffset: 0, failed: null } });
    const events: string[] = [];
    const ok = r.character(7)!.play('Combat_Punch', { fade: 0.1, onEvent: (e) => events.push(e.text) });
    await tick();
    await pump(); // the punch's event arrives before the next clip replaces it
    const missing = r.character(7)!.play('No_Such_Clip', { loop: true });
    r.prefetchClip(7, 'Combat_Kick');
    r.character(7)!.stopClip();
    await tick();
    await pump();
    expect(await ok).toBe(true);
    expect(await missing).toBe(false);
    expect(events).toEqual(['mc hit_mf']); // only the caller that asked for events gets them
    expect(calls.slice(1)).toEqual([['play', 7, 'Combat_Punch', false], ['play', 7, 'No_Such_Clip', true], ['prefetch', 7, 'Combat_Kick'], ['stop', 7]]);
  });

  it("keeps a clip's .ana events coming after it started, until it ends or another clip replaces it", async () => {
    // a worker character whose clips fire their events later (as playback crosses them), not when they start
    const live: { req?: number; onEvent?: (e: { text: string }) => void; onEnd?: () => void }[] = [];
    const replies: AvatarReply[] = [];
    const batches: AvatarBatch[] = [];
    const r = new AvatarsRemote({} as AssetStore, (b) => batches.push(b), async () => {});
    const t: AvatarsTarget = {
      lod: true, set: () => {}, remove: () => {}, clear: () => {}, setHidden: () => {}, prune: () => ({ models: 0, textures: 0 }), prefetchClip: () => {}, place: () => {},
      character: () => ({ play: async (_n, o) => { live.push({ onEvent: o?.onEvent, onEnd: o?.onEnd }); return true; }, stopClip: () => {} }),
    };
    const pump = async () => {
      for (const b of batches.splice(0)) applyAvatarOps(t, b, (m) => replies.push(m), () => {});
      await Promise.resolve(); await Promise.resolve();
      for (const m of replies.splice(0)) r.receive(m);
    };
    r.set(7, { kind: 'npc', rsi: NPC_RSI });
    r.receive({ type: 'avatarFacts', id: 7, facts: { key: 'moa:1234', model: 'm', height: 180, groundOffset: 0, failed: null } });
    const got: string[] = [];
    let ended = 0;
    const p = r.character(7)!.play('Combat_Punch', { onEvent: (e) => got.push('punch:' + e.text), onEnd: () => ended++ });
    await tick(); await pump();
    expect(await p).toBe(true); // answered when it started
    live[0].onEvent!({ text: 'mc hit_mf' }); // later, mid-clip
    await pump();
    expect(got).toEqual(['punch:mc hit_mf']);
    live[0].onEnd!();
    live[0].onEvent!({ text: 'too late' }); // after the end: not delivered
    await pump();
    expect([got.length, ended]).toEqual([1, 1]);
    // a second clip, then a third on the same entity: the second's events stop when the third starts
    void r.character(7)!.play('Combat_Kick', { onEvent: (e) => got.push('kick:' + e.text) });
    await tick(); await pump();
    void r.character(7)!.play('Combat_Block', { onEvent: (e) => got.push('block:' + e.text) });
    await tick(); await pump();
    live[1].onEvent!({ text: 'old' });
    live[2].onEvent!({ text: 'new' });
    await pump();
    expect(got.slice(1)).toEqual(['block:new']);
    // stopping the entity's clip stops its events too
    r.character(7)!.stopClip();
    live[2].onEvent!({ text: 'after stop' });
    await pump();
    expect(got.slice(1)).toEqual(['block:new']);
  });

  it('a clip for an entity the worker has no character for answers false', async () => {
    const { r, pump } = setup();
    r.set(7, { kind: 'npc', rsi: NPC_RSI });
    r.receive({ type: 'avatarFacts', id: 7, facts: { key: 'moa:1234', model: 'm', height: 180, groundOffset: 0, failed: null } });
    const c = r.character(7)!;
    r.remove(7); // gone before the worker got the clip
    const p = c.play('Combat_Punch');
    await tick();
    await pump();
    expect(await p).toBe(false);
  });

  it('settled() sends what is queued first; prune, clear and lod reach the worker; the frame report fills stats and states', async () => {
    const { r, batches, settles, calls, pump, logs } = setup();
    r.set(1, { kind: 'self' });
    await r.settled();
    expect(settles).toEqual([1]); // the set went out before the settle
    r.lod = false;
    r.prune();
    r.clear();
    expect(r.ids()).toEqual([]);
    await tick();
    await pump();
    expect(calls.slice(1)).toEqual([['prune'], ['clear']]);
    expect(logs[0]).toContain('2 cached looks and 3 character textures');
    expect(batches.length).toBe(0);
    r.set(5, { kind: 'npc', rsi: NPC_RSI });
    r.report({ stats: { entities: 1, avatars: 1, loading: 0, failed: 0, markers: 0, models: 1, drawn: 1, animatedThisFrame: 1, updateMs: 0.2, drawCalls: 3, triangles: 900, impostors: 0 }, live: [[5, 'walk', 120.5], [6, 'idle', 0]] });
    expect([r.stats.avatars, r.info(5)!.state, r.info(5)!.speed]).toEqual([1, 'walk', 120.5]);
  });

  it('WorkerBackend: avatars() starts them in the worker, sends batches with the placements transferred, routes the answers', async () => {
    const sent: { m: ToWorker; transfer?: Transferable[] }[] = [];
    const port = { postMessage: (m: ToWorker, transfer?: Transferable[]) => { sent.push({ m, transfer }); }, onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null, onerror: null };
    const b = WorkerBackend.attach(port as never, { maxPixels: 0, peek: () => [800, 600] }, new SettingsStore({ getItem: () => null, setItem: () => {} }));
    const receive = (m: FromWorker) => port.onmessage!({ data: m } as MessageEvent<FromWorker>);
    const r = b.avatars({} as AssetStore);
    expect(sent[0].m.type).toBe('avatarsInit');
    r.set(3, { kind: 'npc', rsi: NPC_RSI });
    r.place(3, [1, 2, 3], 0, 5);
    r.update(0, [0, 0, 0]);
    const batch = sent[1];
    expect(batch.m.type).toBe('avatars');
    expect(batch.transfer?.[0]).toBe((batch.m as Extract<ToWorker, { type: 'avatars' }>).places.buffer);
    receive({ type: 'avatarFacts', id: 3, facts: { key: 'moa:1234', model: 'm', height: 150, groundOffset: 0, failed: null } });
    expect(r.headTop(3)).toBe(2 - 95 + 150);
    const settled = r.settled();
    const ask = sent.at(-1)!.m as Extract<ToWorker, { type: 'avatarsSettled' }>;
    expect(ask.type).toBe('avatarsSettled');
    receive({ type: 'reply', rid: ask.rid });
    await settled;
  });
});
