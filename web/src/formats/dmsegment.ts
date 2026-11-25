import { Reader } from './bin';

/**
 * DirectMusic segment (.sgt, RIFF 'DMSG'), the subset the MxO music uses (tools/probe-music.ts census of all 679 files
 * in resource/music; struct names from the DirectX 8 dmusicf.h):
 *
 *   segh  DMUS_IO_SEGMENT_HEADER (56 bytes, DX8): u32 repeats (always 0), u32 mtLength (music ticks, 768 per quarter
 *         note), u32 mtPlayStart, mtLoopStart, mtLoopEnd (all 0), u32 dwResolution (0, or 0x8000 on 91 files),
 *         i64 rtLength, u32 flags (0), ...
 *   LIST UNFO / UNAM  the segment name (UTF-16).
 *   LIST trkl, RIFF DMTK tracks; trkh (32 bytes) ends in the track's chunk id and list type:
 *     tetr  tempo:  u32 item size (16), items { i32 time, pad, f64 bpm }      (678 files one item; DojoC1 nine)
 *     TIMS  LIST TIMS / tims time signature: u32 item size (8), { i32 time, u8 beats/measure, u8 beat, u16 grids }
 *     seqt  sequence: evtl (MIDI notes; 3 files have any, unused here), curl curves: u32 item size (32), items
 *           DMUS_IO_CURVE_ITEM { i32 start, i32 duration, i32 resetDuration, u32 pchannel, i16 offset,
 *           i16 startValue, i16 endValue, i16 resetValue, u8 type, u8 shape, u8 cc, u8 flags, u16 param, u16 merge }.
 *           Every curve in the install is type 4 (CC) on CC 11 (expression): the fades between music layers.
 *     wavt  wave track: wath { i32 volume, u32 flags }, LIST wavp parts: waph { i32 volume, u32 variations,
 *           u32 pchannel, u32 lockToPart, u32 flags, u32 index }, LIST wavi / LIST wave items:
 *           waih DMUS_IO_WAVE_ITEM_HEADER (72 bytes) { i32 volume, i32 pitch, u32 variations, pad, i64 rtTime,
 *           i64 rtStartOffset, i64 rtReserved, i64 rtDuration, i32 mtLogicalTime, u32 loopStart, u32 loopEnd,
 *           u32 flags, u16 volumeRange, u16 pitchRange, pad }, then LIST DMRF { refh, guid, name, file (UTF-16 wav) }.
 *           In this install rtTime / rtDuration are music ticks (the track is not clock-time): rtTime is the wave's
 *           start in the segment and rtDuration matches the .wav's length at the segment tempo. Volume, pitch, start
 *           offset are 0 and variations 0xffffffff everywhere. Item flags are 0 or 4 (DMUS_WAVEF_NOINVALIDATE: keeps
 *           sounding when another primary segment takes over).
 *     mute  (one file) ignored.
 */
export const DM_PPQ = 768;
/** DMUS_WAVEF_NOINVALIDATE: the wave is not cut when a new primary segment starts. */
export const WAVEF_NOINVALIDATE = 4;

export interface DmTempo { time: number; bpm: number }
export interface DmTimeSig { time: number; beatsPerMeasure: number; beat: number; grids: number }
export interface DmCurve { start: number; duration: number; resetDuration: number; pchannel: number; offset: number; startValue: number; endValue: number; resetValue: number; type: number; shape: number; cc: number; flags: number }
export interface DmWave {
  file: string; name: string;
  /** Start in music ticks (rtTime), and the logical (grid) time it belongs to. */
  time: number; logicalTime: number;
  startOffset: number; duration: number;
  volume: number; pitch: number; variations: number; flags: number;
  pchannel: number; partVolume: number; partVariations: number;
}
export interface DmSegment {
  name: string;
  /** mtLength in ticks: when the next segment starts (the waves may ring on past it). */
  length: number;
  repeats: number; resolution: number;
  tempos: DmTempo[]; timeSigs: DmTimeSig[];
  waves: DmWave[]; curves: DmCurve[];
  /** Track chunk ids in order (e.g. tetr, TIMS, seqt, wavt). */
  tracks: string[];
  trackVolume: number;
}

export const CURVE_SHAPE = { LINEAR: 0, INSTANT: 1, EXP: 2, LOG: 3, SINE: 4 } as const;

interface Chunk { id: string; list?: string; start: number; end: number }

function chunks(bytes: Uint8Array, start: number, end: number): Chunk[] {
  const out: Chunk[] = [];
  const r = new Reader(bytes, start);
  while (r.pos + 8 <= end) {
    const id = r.tag(), size = r.u32();
    const body = r.pos;
    const stop = Math.min(end, body + size);
    if (id === 'RIFF' || id === 'LIST') out.push({ id, list: new Reader(bytes, body).tag(), start: body + 4, end: stop });
    else out.push({ id, start: body, end: stop });
    r.pos = body + size + (size & 1);
  }
  return out;
}
const sub = (b: Uint8Array, c: Chunk, id: string, list?: string) => chunks(b, c.start, c.end).filter((x) => x.id === id && (list === undefined || x.list === list));
const utf16 = (b: Uint8Array, c: Chunk) => { let s = ''; for (let i = c.start; i + 1 < c.end; i += 2) { const v = b[i] | (b[i + 1] << 8); if (!v) break; s += String.fromCharCode(v); } return s; };

export function parseSegment(bytes: Uint8Array): DmSegment {
  const top = chunks(bytes, 0, bytes.length)[0];
  if (!top || top.id !== 'RIFF' || top.list !== 'DMSG') throw new Error('sgt: not a RIFF DMSG');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const segh = sub(bytes, top, 'segh')[0];
  if (!segh) throw new Error('sgt: no segh');
  const seg: DmSegment = {
    name: '', length: v.getUint32(segh.start + 4, true), repeats: v.getUint32(segh.start, true), resolution: v.getUint32(segh.start + 20, true),
    tempos: [], timeSigs: [], waves: [], curves: [], tracks: [], trackVolume: 0,
  };
  const unam = sub(bytes, top, 'LIST', 'UNFO').flatMap((u) => sub(bytes, u, 'UNAM'))[0];
  if (unam) seg.name = utf16(bytes, unam);
  const items = (c: Chunk, each: (at: number) => void) => {
    if (c.end - c.start < 4) return;
    const size = v.getUint32(c.start, true);
    if (!size) return;
    for (let at = c.start + 4; at + size <= c.end; at += size) each(at);
  };
  for (const trkl of sub(bytes, top, 'LIST', 'trkl')) for (const trk of sub(bytes, trkl, 'RIFF', 'DMTK')) {
    const parts = chunks(bytes, trk.start, trk.end);
    const trkh = parts.find((c) => c.id === 'trkh');
    if (trkh) {
      const id = String.fromCharCode(...bytes.subarray(trkh.start + 24, trkh.start + 28)).replace(/\0/g, '');
      const list = String.fromCharCode(...bytes.subarray(trkh.start + 28, trkh.start + 32)).replace(/\0/g, '');
      seg.tracks.push(id || list);
    }
    for (const c of parts) {
      if (c.id === 'tetr') items(c, (at) => seg.tempos.push({ time: v.getInt32(at, true), bpm: v.getFloat64(at + 8, true) }));
      else if (c.id === 'LIST' && c.list === 'TIMS') for (const t of sub(bytes, c, 'tims')) items(t, (at) => seg.timeSigs.push({ time: v.getInt32(at, true), beatsPerMeasure: bytes[at + 4], beat: bytes[at + 5], grids: v.getUint16(at + 6, true) }));
      else if (c.id === 'seqt') for (const cl of sub(bytes, c, 'curl')) items(cl, (at) => seg.curves.push({
        start: v.getInt32(at, true), duration: v.getInt32(at + 4, true), resetDuration: v.getInt32(at + 8, true), pchannel: v.getUint32(at + 12, true),
        offset: v.getInt16(at + 16, true), startValue: v.getInt16(at + 18, true), endValue: v.getInt16(at + 20, true), resetValue: v.getInt16(at + 22, true),
        type: bytes[at + 24], shape: bytes[at + 25], cc: bytes[at + 26], flags: bytes[at + 27],
      }));
      else if (c.id === 'LIST' && c.list === 'wavt') {
        const wath = sub(bytes, c, 'wath')[0];
        if (wath) seg.trackVolume = v.getInt32(wath.start, true);
        for (const part of sub(bytes, c, 'LIST', 'wavp')) {
          const waph = sub(bytes, part, 'waph')[0];
          const partVolume = waph ? v.getInt32(waph.start, true) : 0;
          const partVariations = waph ? v.getUint32(waph.start + 4, true) : 0xffffffff;
          const pchannel = waph ? v.getUint32(waph.start + 8, true) : 0;
          for (const wavi of sub(bytes, part, 'LIST', 'wavi')) for (const wave of sub(bytes, wavi, 'LIST', 'wave')) {
            const h = sub(bytes, wave, 'waih')[0];
            if (!h) continue;
            const ref = sub(bytes, wave, 'LIST', 'DMRF')[0];
            const file = ref ? sub(bytes, ref, 'file')[0] : undefined;
            const name = ref ? sub(bytes, ref, 'name')[0] : undefined;
            const at = h.start;
            const i64 = (o: number) => Number(v.getBigInt64(at + o, true));
            seg.waves.push({
              file: file ? utf16(bytes, file) : '', name: name ? utf16(bytes, name) : '',
              volume: v.getInt32(at, true), pitch: v.getInt32(at + 4, true), variations: v.getUint32(at + 8, true),
              time: i64(16), startOffset: i64(24), duration: i64(40), logicalTime: v.getInt32(at + 48, true), flags: v.getUint32(at + 60, true),
              pchannel, partVolume, partVariations,
            });
          }
        }
      }
    }
  }
  seg.tempos.sort((a, b) => a.time - b.time);
  return seg;
}

/** Seconds from the segment start to music tick `ticks`, through the tempo map (120 BPM when there is none). */
export function ticksToSeconds(seg: Pick<DmSegment, 'tempos'>, ticks: number): number {
  const t = seg.tempos.length ? seg.tempos : [{ time: 0, bpm: 120 }];
  let sec = 0, at = 0, bpm = t[0].bpm || 120;
  for (const x of t) {
    if (x.time > ticks) break;
    if (x.time > at) { sec += (x.time - at) / DM_PPQ * 60 / bpm; at = x.time; }
    bpm = x.bpm || bpm;
  }
  return sec + (ticks - at) / DM_PPQ * 60 / bpm;
}

/** Ticks per measure from the first time signature (beats of 1/beat notes; 4/4 when there is none). */
export function measureTicks(seg: Pick<DmSegment, 'timeSigs'>): number {
  const ts = seg.timeSigs[0];
  if (!ts || !ts.beatsPerMeasure || !ts.beat) return DM_PPQ * 4;
  return ts.beatsPerMeasure * DM_PPQ * 4 / ts.beat;
}

/** Inverse of ticksToSeconds (for boundaries: which tick a time offset falls on). */
export function secondsToTicks(seg: Pick<DmSegment, 'tempos'>, sec: number): number {
  const t = seg.tempos.length ? seg.tempos : [{ time: 0, bpm: 120 }];
  let s = 0, at = 0, bpm = t[0].bpm || 120;
  for (const x of t) {
    if (x.time <= at) { bpm = x.bpm || bpm; continue; }
    const span = (x.time - at) / DM_PPQ * 60 / bpm;
    if (s + span > sec) break;
    s += span; at = x.time; bpm = x.bpm || bpm;
  }
  return at + (sec - s) * bpm / 60 * DM_PPQ;
}

/** The waves a play of the segment starts: those before mtLength (two files list waves past their end). */
export function playableWaves(seg: DmSegment): DmWave[] {
  return seg.waves.filter((w) => w.time >= 0 && w.time < seg.length && w.file);
}
