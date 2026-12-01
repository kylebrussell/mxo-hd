import { describe, expect, it } from 'vitest';
import { ObjectsRemote, PropsRemote, applyObjectOps, type ObjectOp, type ObjectsTarget } from '../src/world/objects-remote';
import { DOOR_STATE, ObjectIndex, type ObjectLook, type StaticObject } from '../src/world/objects';
import type { Entity } from '../src/game/entities';
import type { AssetStore } from '../src/assets';
import type { SectorInfo } from '../src/formats/metr';
import { WorkerBackend } from '../src/render/worker-backend';
import { SettingsStore } from '../src/render/settings';
import type { FromWorker, ToWorker } from '../src/render/worker-protocol';

/** docs/RENDER-WORKER.md step 3b: the page's index of doors and props against a stand-in for the worker's layers. */
const DOOR_GOID = 6954, CABINET_GOID = 100, NOMODEL_GOID = 200;
const st = (key: string, goid: number, pos: [number, number, number], o: Partial<StaticObject> = {}): StaticObject => ({
  key, mxoId: 0x100000 + Number(key.replace(/\D/g, '')), sector: 1, staticId: Number(key.replace(/\D/g, '')), goid, pos, quat: [0, 0, 0, 1], yaw: 0, source: 'sector', door: goid === DOOR_GOID, ...o,
});
const door = st('s1', DOOR_GOID, [1000, 0, 1000]);
const cabinet = st('s2', CABINET_GOID, [1100, 0, 1000]);
const marker = st('s3', NOMODEL_GOID, [1050, 0, 1000]);
const sector = { index: 1 } as SectorInfo;
const u32 = (v: number) => new Uint8Array([v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]);
const doorView = (state: number): Entity => ({
  view: 40, goid: DOOR_GOID, kind: 'object', spawn: 0, name: null, pos: [1000, 145, 1000], yaw: null,
  attrs: { CurrentState: u32(state) }, created: 0, updated: 0, updates: 0, snaps: [],
});
const tick = () => new Promise<void>((ok) => queueMicrotask(ok));

const LOOKS: Record<number, ObjectLook> = {
  [CABINET_GOID]: { goid: CABINET_GOID, name: 'Filing Cabinet', model: 0xabc, anims: [], halfExtents: null } as unknown as ObjectLook,
  [NOMODEL_GOID]: { goid: NOMODEL_GOID, name: 'Spawner', model: 0, anims: [], halfExtents: null } as unknown as ObjectLook,
};

function setup() {
  const sent: ObjectOp[][] = [];
  const r = new ObjectsRemote({} as AssetStore, (ops) => sent.push(ops));
  r.catalog = { look: async (g: number) => LOOKS[g] ?? null } as never;
  const props = new PropsRemote(r);
  // the worker's side: a real (GPU-free) index, as WorldObjects is one
  class WorkerIndex extends ObjectIndex { cleared = 0; resets = 0; clear() { this.views.clear(); this.cleared++; } reset() { this.resetIndex(); this.resets++; } }
  const calls: unknown[][] = [];
  const t: ObjectsTarget & { objects: WorkerIndex } = {
    objects: new WorkerIndex(), entities: new Map(),
    props: { refresh: (eye) => { calls.push(['refresh', eye ?? null]); }, playClip: (id, n, loop) => { calls.push(['clip', id, n, loop ?? false]); return true; } },
  };
  const pump = () => { for (const ops of sent.splice(0)) applyObjectOps(t, ops); };
  return { r, props, sent, t, calls, pump };
}

describe('doors and props drawn in the render worker (page side)', () => {
  it('keeps the gameplay index on the page and gives the worker the same statics and views, in order', async () => {
    const { r, sent, t, pump } = setup();
    r.addSectorStatics(sector, [door, cabinet, marker]);
    r.onEntity('add', doorView(DOOR_STATE.closed));
    r.onEntity('add', { ...doorView(0), view: 7, kind: 'npc', goid: 1 }); // not an object: not forwarded
    expect(sent.length).toBe(0); // sent at the end of the task
    await tick();
    expect(sent[0].map((o) => o.o)).toEqual(['statics', 'entity']);
    // the page answers the gameplay questions itself
    expect(r.doorsNear(1000, 0, 1000)[0]).toBe(door);
    expect(r.doorState(door)).toBe(DOOR_STATE.closed);
    expect(r.gate(1000, 0, 1000, null as never, null as never)).toBe(true); // closed: shut
    pump();
    expect(t.objects.statics.map((s) => s.key)).toEqual(['s1', 's2', 's3']);
    expect(t.objects.doorState(t.objects.statics[0])).toBe(DOOR_STATE.closed);
    // the door opens: the worker's view is the same object, updated in place (WorldObjects re-reads it when it plans)
    const workerEntity = t.entities.get(40);
    const e = doorView(DOOR_STATE.open);
    r.onEntity('update', e);
    e.attrs.CurrentState = u32(DOOR_STATE.closing); // the page's entity changes later: the worker's copy doesn't
    await tick(); pump();
    expect(t.entities.get(40)).toBe(workerEntity);
    expect(t.objects.doorState(t.objects.statics[0])).toBe(DOOR_STATE.open);
    expect(r.gate(1000, 0, 1000, null as never, null as never)).toBe(false); // open on the page too
    r.onEntity('remove', e);
    await tick(); pump();
    expect([t.objects.views.size, t.entities.size, r.views.size]).toEqual([0, 0, 0]);
  });

  it('forwards the creations\' static ids, clear and reset (with the reset hooks on the page)', async () => {
    const { r, sent, t, pump } = setup();
    r.addSectorStatics(sector, [door]);
    r.noteCreations([{ type: 'create', view: 40, staticId: 1 }, { type: 'update', view: 41 }, { type: 'create', view: 42 }]);
    await tick();
    expect(sent[0][1]).toEqual({ o: 'creations', events: [{ type: 'create', view: 40, staticId: 1 }] });
    let hooks = 0;
    r.onReset.add(() => hooks++);
    r.clear();
    r.reset();
    await tick(); pump();
    expect([t.objects.cleared, t.objects.resets, hooks, r.statics.length]).toEqual([1, 1, 1, 0]);
    expect(r.hasSector(1)).toBe(false);
  });

  it('info() joins the page\'s view state with what the worker drew', () => {
    const { r } = setup();
    r.addSectorStatics(sector, [door]);
    r.onEntity('add', doorView(DOOR_STATE.open));
    expect(r.info(door)).toMatchObject({ state: 'open', drawn: false, model: null, playing: null });
    r.report({ drawn: 1, shown: [['s1', { drawn: true, model: 'door01', failed: null, playing: DOOR_STATE.open, clip: 'opening', clipTime: 0.4, clips: ['opening', 'closing'] }]], failures: [['s9', 'no model']] });
    expect(r.info(door)).toMatchObject({ view: 40, state: 'open', history: ['open'], drawn: true, model: 'door01', playing: 'open', clip: 'opening', clipTime: 0.4 });
    expect([r.stats.drawn, [...r.failures]]).toEqual([1, [['s9', 'no model']]]);
  });

  it('props: picks and use handlers on the page from its index and the gob catalog; drawn props from the worker', async () => {
    const { r, props, sent, calls, pump } = setup();
    r.addSectorStatics(sector, [door, cabinet, marker]);
    props.candidates(); // starts the looks
    await tick(); await tick();
    expect(props.candidates().map((s) => s.key)).toEqual(['s2']); // the door and the model-less marker aren't props
    const p = props.pick([1090, 0, 1000]);
    expect(p).toMatchObject({ key: 's2', name: 'Filing Cabinet', drawn: false });
    let used: string | null = null;
    const off = props.onUse(CABINET_GOID, (x) => { used = x.name; });
    expect((await props.use([1090, 0, 1000]))?.key).toBe('s2');
    expect(used).toBe('Filing Cabinet');
    off();
    expect(await props.use([1090, 0, 1000])).toBeNull();
    // nothing drawn yet: a clip isn't sent
    expect(props.playClip('s2', 0)).toBe(false);
    r.report({ drawn: 0, shown: [], props: { stats: { ...props.stats(), drawn: 1, drawCalls: 4 }, shown: [['s2', 'cabinet.prop', null]] } });
    expect(props.drawnNear([1090, 0, 1000], 100).map((x) => [x.key, x.drawn, x.model])).toEqual([['s2', true, 'cabinet.prop']]);
    expect(props.stats([1090, 0, 1000], 100)).toMatchObject({ drawn: 1, drawCalls: 4, drawnNear: 1 });
    // a report without a shown list keeps the last one
    r.report({ drawn: 0, shown: [], props: { stats: props.stats() } });
    expect(props.drawnNear([1090, 0, 1000], 100).length).toBe(1);
    expect(props.playClip(cabinet.mxoId, 1, true)).toBe(true);
    props.refresh([1, 2, 3]);
    await tick(); pump();
    expect(calls).toEqual([['clip', cabinet.mxoId, 1, true], ['refresh', [1, 2, 3]]]);
    expect(sent.length).toBe(0);
    r.reset(); // the reset hook forgets what was drawn
    expect(props.drawnNear([1090, 0, 1000], 100).length).toBe(0);
  });

  it('WorkerBackend: objects() starts the layers in the worker and routes the reports', async () => {
    const sent: ToWorker[] = [];
    const port = { postMessage: (m: ToWorker) => { sent.push(m); }, onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null, onerror: null };
    const b = WorkerBackend.attach(port as never, { maxPixels: 0, peek: () => [800, 600] }, new SettingsStore({ getItem: () => null, setItem: () => {} }));
    const { objects, props } = b.objects({} as AssetStore);
    expect(sent[0].type).toBe('objectsInit');
    objects.addSectorStatics(sector, [door]);
    await tick();
    expect(sent[1]).toMatchObject({ type: 'objects', ops: [{ o: 'statics', sector: 1 }] });
    const report = {
      seq: 1, cpuMs: 1, renderCpuMs: 1, updateMs: 0, lastGpuMs: null, parts: {}, passes: null,
      chain: { renderWidth: 800, renderHeight: 600, outputWidth: 800, outputHeight: 600, scale: 1, gpuMs: null, passes: null, aa: 'off', sampleCount: 1 },
      sampleCount: 1, drawCalls: 0, triangles: 0, submittedAt: 0, sentAt: 0, fresh: true,
      objects: { drawn: 1, shown: [['s1', { drawn: true, model: 'door01', failed: null, playing: null, clip: null, clipTime: null, clips: [] }]], props: { stats: props.stats(), shown: [] } },
    };
    port.onmessage!({ data: { type: 'frame', report } } as unknown as MessageEvent<FromWorker>);
    expect(objects.info(door).model).toBe('door01');
  });
});
