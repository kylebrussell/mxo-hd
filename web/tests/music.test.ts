/**
 * Music data and the music state machine, on synthetic bytes built here (no game data): music.mfb, DirectMusic
 * segments (.sgt), the .metr sector property block (Music Group) and src/audio/music-plan.ts.
 */
import { describe, expect, it } from 'vitest';
import { MFB_MAGIC, mfbSegments, parseMusicMfb } from '../src/formats/music-mfb';
import { DM_PPQ, WAVEF_NOINVALIDATE, measureTicks, parseSegment, playableWaves, secondsToTicks, ticksToSeconds } from '../src/formats/dmsegment';
import { MUSIC_GROUP_PROP, fourccText, musicGroups, parseMetrProps } from '../src/formats/metr-props';
import { CURVE_SHAPE } from '../src/formats/dmsegment';
import { Envelope, MusicSequencer, ccGain, curvePoints, curveValue, entryNode, nextBoundary, targetTheme } from '../src/audio/music-plan';

// ------------------------------------------------------------------ byte builders
class W {
  b: number[] = [];
  u8(v: number) { this.b.push(v & 0xff); return this; }
  u16(v: number) { this.b.push(v & 0xff, (v >> 8) & 0xff); return this; }
  u32(v: number) { for (let i = 0; i < 4; i++) this.b.push((v >>> (8 * i)) & 0xff); return this; }
  i32(v: number) { return this.u32(v >>> 0); }
  f32(v: number) { const d = new DataView(new ArrayBuffer(4)); d.setFloat32(0, v, true); this.b.push(...new Uint8Array(d.buffer)); return this; }
  f64(v: number) { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v, true); this.b.push(...new Uint8Array(d.buffer)); return this; }
  i64(v: number) { const d = new DataView(new ArrayBuffer(8)); d.setBigInt64(0, BigInt(v), true); this.b.push(...new Uint8Array(d.buffer)); return this; }
  tag(t: string) { for (const c of t) this.b.push(c.charCodeAt(0)); return this; }
  pstr(s: string) { this.u8(s.length); return this.tag(s); }
  s16(s: string) { this.u16(s.length); return this.tag(s); }
  raw(a: number[] | Uint8Array) { this.b.push(...a); return this; }
  zeros(n: number) { for (let i = 0; i < n; i++) this.b.push(0); return this; }
  get bytes() { return new Uint8Array(this.b); }
}

function mfb() {
  const w = new W().u16(4).u16(MFB_MAGIC).u16(3);
  // theme "RichlandAM": nodes 1 -> 2 -> 1, node 2 has a transition to Combat
  w.pstr('RichlandAM').u16(0).u16(2);
  w.u32(1).u32(0).u32(2).u32(0).u32(1).u8(0).u16(1).pstr('RichA1.sgt').u16(0);
  w.u32(2).u32(0).u32(1).u32(1).u32(1).u8(0).u16(1).pstr('RichA2.sgt').u16(1).pstr('Combat').u16(1).u32(1).pstr('RichToCombat.sgt');
  // theme "Combat": two entries (5, 7), each loops to itself; 5 transitions back
  w.pstr('Combat').u16(2).u32(5).u32(7).u16(2);
  w.u32(5).u32(0).u32(5).u32(0).u32(1).u8(0).u16(1).pstr('Fight1.sgt').u16(1).pstr('RichlandAM').u16(1).u32(1).pstr('RoboExit.sgt');
  w.u32(7).u32(0).u32(7).u32(0).u32(1).u8(0).u16(1).pstr('Fight2.sgt').u16(0);
  // theme "RichlandPM": one node
  w.pstr('RichlandPM').u16(0).u16(1);
  w.u32(1).u32(0).u32(1).u32(0).u32(1).u8(0).u16(1).pstr('RichN1.sgt').u16(0);
  w.u16(0).u16(1);
  w.pstr('Richland').tag('DRic').pstr('RichlandPM').pstr('Combat').pstr('RichlandAM').pstr('RichlandPM').u32(77).u32(0);
  return parseMusicMfb(w.bytes);
}

function chunk(id: string, body: number[] | Uint8Array): number[] {
  const w = new W().tag(id).u32(body.length).raw(body);
  if (body.length & 1) w.u8(0);
  return w.b;
}
const list = (kind: 'RIFF' | 'LIST', type: string, ...kids: number[][]) => chunk(kind, [...new W().tag(type).b, ...kids.flat()]);
const utf16 = (s: string) => { const w = new W(); for (const c of s) w.u16(c.charCodeAt(0)); return w.u16(0).b; };
function trkh(id: string, listType = '') {
  const w = new W().zeros(16).u32(0).u32(0);
  w.tag((id + '\0\0\0\0').slice(0, 4)).tag((listType + '\0\0\0\0').slice(0, 4));
  return chunk('trkh', w.b);
}

function sgt() {
  const segh = new W().u32(0).u32(DM_PPQ * 8).u32(0).u32(0).u32(0).u32(0).i64(0).u32(0).zeros(56 - 32).b;
  const tempo = list('RIFF', 'DMTK', trkh('tetr'), chunk('tetr', new W().u32(16).i32(0).u32(0).f64(120).i32(DM_PPQ * 4).u32(0).f64(60).b));
  const tims = list('RIFF', 'DMTK', trkh('', 'TIMS'), list('LIST', 'TIMS', chunk('tims', new W().u32(8).i32(0).u8(3).u8(4).u16(4).b)));
  const curve = new W().i32(DM_PPQ).i32(DM_PPQ * 2).i32(0).u32(10).u16(0).u16(127).u16(0).u16(0).u8(4).u8(CURVE_SHAPE.LINEAR).u8(11).u8(0).u16(0).u16(0).b;
  const seqt = list('RIFF', 'DMTK', trkh('seqt'), chunk('seqt', chunk('curl', new W().u32(32).raw(curve).b)));
  const waih = (time: number, flags: number) => new W().i32(0).i32(0).u32(0xffffffff).u32(0).i64(time).i64(0).i64(0).i64(DM_PPQ * 4).i32(time).u32(0).u32(0).u32(flags).u16(0).u16(0).u32(0).b;
  const wave = (file: string, time: number, flags: number) => list('LIST', 'wave', chunk('waih', waih(time, flags)), list('LIST', 'DMRF', chunk('refh', new W().zeros(20).b), chunk('name', utf16(file.replace('.wav', ''))), chunk('file', utf16(file))));
  const part = list('LIST', 'wavp', chunk('waph', new W().i32(-300).u32(0xffffffff).u32(10).u32(0).u32(0).u32(0).b),
    list('LIST', 'wavi', wave('A1.wav', 0, WAVEF_NOINVALIDATE), wave('A2.wav', DM_PPQ * 4, 0), wave('Late.wav', DM_PPQ * 9, 0)));
  const wavt = list('RIFF', 'DMTK', trkh('', 'wavt'), list('LIST', 'wavt', chunk('wath', new W().i32(-100).u32(0).b), part));
  const unfo = list('LIST', 'UNFO', chunk('UNAM', utf16('RichA1')));
  return list('RIFF', 'DMSG', chunk('segh', segh), unfo, list('LIST', 'trkl', tempo, tims, seqt, wavt));
}

// ------------------------------------------------------------------ music.mfb
describe('music.mfb', () => {
  it('parses themes, nodes, transitions and groups', () => {
    const m = mfb();
    expect(m.version).toBe(4);
    expect([...m.themes.keys()]).toEqual(['RichlandAM', 'Combat', 'RichlandPM']);
    const am = m.themes.get('RichlandAM')!;
    expect(am.nodes.get(1)!.next).toBe(2);
    expect(am.nodes.get(2)!.transitions).toEqual([{ target: 'Combat', u16: 1, u32: 1, segment: 'RichToCombat.sgt' }]);
    expect(m.themes.get('Combat')!.entries).toEqual([5, 7]);
    const g = m.groups.get('DRic')!;
    expect(g).toMatchObject({ name: 'Richland', indoor: 'RichlandPM', combat: 'Combat', day: 'RichlandAM', night: 'RichlandPM', p: 77, q: 0 });
    expect([...mfbSegments(m)].sort()).toEqual(['Fight1.sgt', 'Fight2.sgt', 'RichA1.sgt', 'RichA2.sgt', 'RichN1.sgt', 'RichToCombat.sgt', 'RoboExit.sgt']);
  });
  it('rejects a wrong magic', () => {
    expect(() => parseMusicMfb(new W().u16(4).u16(0xbeef).u16(0).bytes)).toThrow(/magic/);
  });
});

// ------------------------------------------------------------------ segments
describe('DirectMusic segment', () => {
  const seg = parseSegment(new Uint8Array(sgt()));
  it('reads the header, name, tempo map, time signature, curves and waves', () => {
    expect(seg.name).toBe('RichA1');
    expect(seg.length).toBe(DM_PPQ * 8);
    expect(seg.tempos.map((t) => t.bpm)).toEqual([120, 60]);
    expect(seg.timeSigs[0]).toMatchObject({ beatsPerMeasure: 3, beat: 4 });
    expect(seg.tracks).toEqual(['tetr', 'TIMS', 'seqt', 'wavt']);
    expect(seg.trackVolume).toBe(-100);
    expect(seg.curves).toHaveLength(1);
    expect(seg.curves[0]).toMatchObject({ start: DM_PPQ, duration: DM_PPQ * 2, pchannel: 10, startValue: 127, endValue: 0, type: 4, cc: 11 });
    expect(seg.waves.map((w) => w.file)).toEqual(['A1.wav', 'A2.wav', 'Late.wav']);
    expect(seg.waves[0]).toMatchObject({ pchannel: 10, partVolume: -300, flags: WAVEF_NOINVALIDATE, time: 0 });
    expect(seg.waves[1].time).toBe(DM_PPQ * 4);
  });
  it('plays only the waves that start before mtLength', () => {
    expect(playableWaves(seg).map((w) => w.file)).toEqual(['A1.wav', 'A2.wav']);
  });
  it('converts ticks through the tempo map and back', () => {
    expect(ticksToSeconds(seg, DM_PPQ * 4)).toBeCloseTo(2, 9); // four beats at 120
    expect(ticksToSeconds(seg, DM_PPQ * 6)).toBeCloseTo(4, 9); // then two at 60
    expect(secondsToTicks(seg, 4)).toBeCloseTo(DM_PPQ * 6, 6);
    expect(secondsToTicks(seg, 1)).toBeCloseTo(DM_PPQ * 2, 6);
    expect(ticksToSeconds({ tempos: [] }, DM_PPQ)).toBeCloseTo(0.5, 9);
    expect(measureTicks(seg)).toBe(DM_PPQ * 3);
    expect(measureTicks({ timeSigs: [] })).toBe(DM_PPQ * 4);
  });
  it('rejects other RIFF files', () => {
    expect(() => parseSegment(new Uint8Array(list('RIFF', 'WAVE', chunk('fmt ', [0, 0]))))).toThrow(/DMSG/);
  });
});

// ------------------------------------------------------------------ .metr sector properties
function sector(index: number, path: string, group: string | null) {
  const head = (tag: string, body: number[]) => [...new W().tag(tag).u32(0x101).u32(body.length).u32(0xffffffff).b, ...body];
  const dsst = new W().u32(3);
  for (const [id, s] of [[1, 'Boundary'], [2, 'Info'], [3, 'Music Group']] as const) dsst.u32(id).u32(1).s16(s).u32(0).u32(0);
  const dsit = new W().u32(1).u32(5).u32(1).u32(3).u16(1).u16(0).u16(2).u16(0).u16(3).u16(0).u32(0).u32(0);
  const dspd = new W().u32(1).u32(5).u32(5).u32(1).u32(0).u32(0);
  const body = [...head('DSST', dsst.b), ...head('DSIT', dsit.b), ...head('DSPD', dspd.b)];
  const dshd = head('DSHD', body);
  const vals = group ? new W().u32(1).u32(5).raw(new W().tag(group).b).b : new W().u32(0).b;
  const ishd = head('ISHD', head('ISPI', vals));
  const inner = new W().u32(0).s16(path).u16(index).zeros(8).raw(dshd).u32(6).raw(ishd).b;
  return new W().tag('SCIN').u32(inner.length - 4).raw(inner).b;
}
describe('.metr sector properties', () => {
  it('reads Boundary/Info/Music Group per sector', () => {
    const a = sector(3, 'worlds\\x\\a', 'DRic'), b = sector(9, 'worlds\\x\\b', null);
    const bytes = new W().zeros(10).tag('SINS').u32(0).u32(2).raw(a).raw(b).bytes;
    const s = parseMetrProps(bytes);
    expect(s.map((x) => [x.index, x.path])).toEqual([[3, 'worlds/x/a'], [9, 'worlds/x/b']]);
    expect(fourccText(s[0].props.get(MUSIC_GROUP_PROP))).toBe('DRic');
    expect(s[0].types.get(MUSIC_GROUP_PROP)).toBe(1);
    expect([...musicGroups(bytes)]).toEqual([[3, 'DRic']]);
    expect(fourccText(0)).toBe('');
  });
});

// ------------------------------------------------------------------ the state machine
describe('music plan', () => {
  const m = mfb();
  it('picks the theme from the scene, group, combat, indoors and night', () => {
    expect(targetTheme(m, { scene: 'world', group: 'DRic' })).toBe('RichlandAM');
    expect(targetTheme(m, { scene: 'world', group: 'DRic', night: true })).toBe('RichlandPM');
    expect(targetTheme(m, { scene: 'world', group: 'DRic', indoors: true })).toBe('RichlandPM');
    expect(targetTheme(m, { scene: 'world', group: 'DRic', combat: true, indoors: true })).toBe('Combat');
    expect(targetTheme(m, { scene: 'world', group: 'XXXX' })).toBeNull();
    expect(targetTheme(m, { scene: 'none', group: 'DRic' })).toBeNull();
    expect(targetTheme(m, { scene: 'character' })).toBeNull(); // no "Character" theme in this file
  });
  it('enters at a random entry node, else node 1', () => {
    expect(entryNode(m.themes.get('Combat')!, () => 0.99)).toBe(7);
    expect(entryNode(m.themes.get('Combat')!, () => 0)).toBe(5);
    expect(entryNode(m.themes.get('RichlandAM')!)).toBe(1);
  });
  it('walks the graph: next, transition, after-transition, cut', () => {
    const s = new MusicSequencer(m, () => 0);
    let st = s.next('RichlandAM')!;
    expect(st).toMatchObject({ kind: 'node', node: 1, segment: 'RichA1.sgt', via: 'start' });
    s.commit(st);
    st = s.next('RichlandAM')!;
    expect(st).toMatchObject({ node: 2, segment: 'RichA2.sgt', via: 'next' });
    s.commit(st);
    st = s.next('Combat')!;
    expect(st).toMatchObject({ kind: 'transition', segment: 'RichToCombat.sgt', to: 'Combat', via: 'transition' });
    s.commit(st);
    expect(s.theme).toBe('Combat');
    st = s.next('Combat')!;
    expect(st).toMatchObject({ kind: 'node', theme: 'Combat', node: 5, via: 'after-transition' });
    s.commit(st);
    st = s.next('RichlandPM')!; // no transition from Combat node 5 to the night theme
    expect(st).toMatchObject({ theme: 'RichlandPM', node: 1, via: 'cut' });
    expect(s.next(null)).toBeNull();
  });
  it('uses a preselected entry once', () => {
    let r = 0.99;
    const s = new MusicSequencer(m, () => r);
    expect(s.preselect('Combat')).toBe(7);
    r = 0;
    expect(s.preselect('Combat')).toBe(7); // kept
    const st = s.next('Combat')!;
    expect(st.node).toBe(7);
    s.commit(st);
    expect(s.preselected.has('Combat')).toBe(false);
    expect(s.preselect('Nope')).toBeNull();
  });
  it('maps CC values to gain and curve shapes', () => {
    expect(ccGain(127)).toBe(1);
    expect(ccGain(0)).toBe(0);
    expect(ccGain(63.5)).toBeCloseTo(0.25, 9);
    expect(curveValue({ startValue: 0, endValue: 100, shape: CURVE_SHAPE.LINEAR }, 0.5)).toBe(50);
    expect(curveValue({ startValue: 0, endValue: 100, shape: CURVE_SHAPE.EXP }, 0.5)).toBe(25);
    expect(curveValue({ startValue: 0, endValue: 100, shape: CURVE_SHAPE.SINE }, 0.5)).toBeCloseTo(50, 9);
    expect(curveValue({ startValue: 0, endValue: 100, shape: CURVE_SHAPE.INSTANT }, 0)).toBe(100);
    const pts = curvePoints({ startValue: 127, endValue: 0, shape: CURVE_SHAPE.LINEAR }, 2);
    expect(pts[0]).toEqual([0, 1]);
    expect(pts.at(-1)).toEqual([2, 0]);
    expect(curvePoints({ startValue: 0, endValue: 127, shape: CURVE_SHAPE.INSTANT }, 2)).toEqual([[0, 1]]);
  });
  it('keeps its own record of a gain envelope, cut and trimmed', () => {
    const e = new Envelope(1);
    e.set(1, 1); e.ramp(3, 0);
    expect(e.valueAt(0)).toBe(1);
    expect(e.valueAt(2)).toBeCloseTo(0.5, 9);
    expect(e.cut(2)).toBeCloseTo(0.5, 9);
    expect(e.valueAt(5)).toBeCloseTo(0.5, 9);
    e.ramp(4, 1);
    expect(e.valueAt(3)).toBeCloseTo(0.75, 9);
    e.trim(10);
    expect(e.points.length).toBe(1);
    expect(e.valueAt(10)).toBe(1);
  });
  it('finds the next grid boundary', () => {
    expect(nextBoundary(10, 2, 11)).toBe(12);
    expect(nextBoundary(10, 2, 12)).toBe(12);
    expect(nextBoundary(10, 0, 11)).toBe(11);
  });
});
