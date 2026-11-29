import { Reader } from './bin';
import { readObjHeader, str8 } from './lithobj';

/**
 * .ana animation clip (8,400 files; all parse to the byte, every rotation key is a unit quaternion).
 *
 *   object header (version 14, flags 1)
 *   u8 flags                 bit 0: event list follows. bit 1: set on 1,290 clips (meaning not established)
 *   u16 duration (ms)
 *   u32 skeleton rid         the skeleton the clip was authored on (6,389 clips: pre_production 0x240000dd)
 *   flags & 1: u8 n, n x (u16 time ms, u16 length, char[length] text incl. NUL)
 *                            e.g. "sound left_footstep", "mc dodge_swoosh", "FX image_trail 0 attached"
 *   u16 trackCount
 *   per track:
 *     u16 bone index         (in the clip's skeleton; equals the track's position)
 *     str8 bone name, f32 weight (1 or 0)
 *     u16 posKeys, u16 rotKeys, u16 keys
 *     keys x (u8 flags, u16 time ms,
 *             flags & 1: f32 pos[3]         local translation (parent space)
 *             flags & 2: f32 quat[4] x,y,z,w local rotation)
 *             flags 4/8 carry no data (seen as 0x0f, 0x0a, 0x05, 0x0e, 0x0d, 0x00)
 */
export interface AnaEvent { time: number; text: string }
export interface AnaTrack {
  bone: number;
  name: string;
  weight: number;
  posTimes: Float32Array; // seconds
  pos: Float32Array; // 3 per key
  rotTimes: Float32Array;
  rot: Float32Array; // 4 per key (x,y,z,w)
}
export interface Ana { flags: number; duration: number; skeleton: number; events: AnaEvent[]; tracks: AnaTrack[] }

export function parseAna(bytes: Uint8Array): Ana {
  const r = new Reader(bytes);
  readObjHeader(r, 'ana', 14);
  const flags = r.u8();
  const duration = r.u16() / 1000;
  const skeleton = r.u32();
  const events: AnaEvent[] = [];
  if (flags & 1) {
    const n = r.u8();
    for (let i = 0; i < n; i++) {
      const time = r.u16() / 1000;
      const len = r.u16();
      const b = r.bytesAt(len);
      let text = '';
      for (let k = 0; k < len && b[k]; k++) text += String.fromCharCode(b[k]);
      events.push({ time, text });
    }
  }
  const nt = r.u16();
  const tracks: AnaTrack[] = [];
  for (let t = 0; t < nt; t++) {
    const bone = r.u16();
    const name = str8(r);
    const weight = r.f32();
    const np = r.u16(), nr = r.u16(), nk = r.u16();
    const posTimes = new Float32Array(np), pos = new Float32Array(np * 3), rotTimes = new Float32Array(nr), rot = new Float32Array(nr * 4);
    let ip = 0, ir = 0;
    for (let k = 0; k < nk; k++) {
      const f = r.u8();
      const time = r.u16() / 1000;
      if (f & 1) {
        if (ip >= np) throw new Error(`ana: track ${name} has more position keys than ${np}`);
        posTimes[ip] = time; pos[ip * 3] = r.f32(); pos[ip * 3 + 1] = r.f32(); pos[ip * 3 + 2] = r.f32(); ip++;
      }
      if (f & 2) {
        if (ir >= nr) throw new Error(`ana: track ${name} has more rotation keys than ${nr}`);
        rotTimes[ir] = time; for (let c = 0; c < 4; c++) rot[ir * 4 + c] = r.f32(); ir++;
      }
    }
    if (ip !== np || ir !== nr) throw new Error(`ana: track ${name} key counts ${ip}/${np} ${ir}/${nr}`);
    tracks.push({ bone, name, weight, posTimes, pos, rotTimes, rot });
  }
  if (r.remaining) throw new Error(`ana: ${r.remaining} trailing bytes`);
  return { flags, duration, skeleton, events, tracks };
}
