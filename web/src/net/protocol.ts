/**
 * Game-level records the browser builds and reads. The proxy (proxy/) only carries them: it owns the transport
 * (auth, margin, the UDP session's crypto, sequencing and acks) and passes RPC records and 03 view lists through as hex.
 * Layouts are from mxo-hd (read-only reference); each function names its source.
 */

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function unhex(s: string): Uint8Array {
  const c = s.replace(/\s+/g, '');
  const out = new Uint8Array(c.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(c.substr(i * 2, 2), 16);
  return out;
}

const f32le = (v: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return b; };
const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** RPC opcodes this client uses (client→server). */
export const RPC = {
  /** CLIENT_SPAWN_READY: the map is loaded; the server answers with the self-view creation. */
  spawnReady: '05',
  /** LoadingComplete (native OnEnterWorld marker), sent after the self spawn. */
  loadingComplete: '0c01',
} as const;

/**
 * The server's world-load RPC (SERVER_LOAD_WORLD_CMD 06, WorldServerPackets.SendWorldLoad):
 * `06 0e00 0000 <u32 instance> <sim time> 01 <u16 weather> <u16 len> path 00 <u16 len> env 00`.
 * Returns the .metr path, or null when the record isn't one.
 */
export function parseLoadWorld(rec: Uint8Array): { metr: string; env: string } | null {
  if (rec[0] !== 0x06 || rec.length < 16) return null;
  // The path is the first length-prefixed string that starts with "resource/"; search rather than trust the sim-time width.
  for (let i = 1; i + 2 < rec.length; i++) {
    const len = rec[i] | (rec[i + 1] << 8);
    if (len < 10 || i + 2 + len > rec.length || rec[i + 2 + len - 1] !== 0) continue;
    const s = ascii(rec, i + 2, len - 1);
    if (!s.startsWith('resource/') || !s.endsWith('.metr')) continue;
    const j = i + 2 + len;
    const envLen = j + 2 <= rec.length ? rec[j] | (rec[j + 1] << 8) : 0;
    const env = envLen > 0 && j + 2 + envLen <= rec.length ? ascii(rec, j + 2, envLen - 1) : '';
    return { metr: s, env };
  }
  return null;
}

/**
 * System / chat text from the server (SERVER_CHAT_MESSAGE_RESPONSE 0x2e on CR2, 0x2d on CR1; ChatPackets.BuildSystemChatMessage):
 * `<op> <type> <34 bytes> <u16 len incl. NUL> text 00`.
 */
export function parseChat(rec: Uint8Array): { type: number; text: string } | null {
  if ((rec[0] !== 0x2e && rec[0] !== 0x2d) || rec.length < 39) return null;
  const len = rec[36] | (rec[37] << 8);
  if (len < 1 || 38 + len > rec.length) return null;
  return { type: rec[1], text: ascii(rec, 38, len - 1) };
}

/**
 * A chat line or ?command from the client (ChatHandler.processChat; HeadlessPlayer.SendChat):
 * `28 <type> 00 08 00 00 00 00 <u16 len incl. NUL> text 00`. Type 0x10 is area chat.
 */
export function chatRecord(text: string, type = 0x10): Uint8Array {
  const body = new TextEncoder().encode(text);
  const n = body.length + 1;
  return cat([0x28, type, 0x00, 0x08, 0, 0, 0, 0, n & 0xff, n >> 8], body, [0]);
}

/**
 * The client's own-view update in a protocol 03 list (SelfViewUpdate / SelfViewEntry, HeadlessClient scenarios):
 * `02 00` (view 2) `01` (state part) `<flags>` `[yaw u8 if 0x04]` `[x y z f32 if 0x08]` `00 00`.
 */
export function selfMoveViewList(x: number, y: number, z: number, yaw?: number): Uint8Array {
  const flags = 0x08 | (yaw !== undefined ? 0x04 : 0);
  return cat([0x02, 0x00, 0x01, flags], yaw !== undefined ? [yaw & 0xff] : [], f32le(x), f32le(y), f32le(z), [0, 0]);
}

/** Radians (0 = +Z, increasing clockwise seen from above, as the camera's yaw) to the u8 yaw interval. */
export const yawToByte = (radians: number) => ((Math.round((radians / (Math.PI * 2)) * 256) % 256) + 256) % 256;
export const byteToYaw = (b: number) => (b / 256) * Math.PI * 2;

/** The Position attribute of a creation record: three f64 LE (LtVector3d). */
export function parsePosition(attrHex: string | undefined): [number, number, number] | null {
  if (!attrHex || attrHex.length !== 48) return null;
  const dv = new DataView(unhex(attrHex).buffer);
  return [dv.getFloat64(0, true), dv.getFloat64(8, true), dv.getFloat64(16, true)];
}

export interface StateUpdate { view: number; offset: number; flags: number; action?: number; yaw?: number; pos?: [number, number, number] }

/**
 * @deprecated Stage 2's byte search, kept for its tests: play.ts now parses whole lists with src/net/views.ts.
 *
 * Another player's movement as the server relays it to this client (WorldServer.SendViewPacketToAllPlayers +
 * SelfViewUpdate.ToForwardedUpdate): `<view u16 LE> 01 <flags> [action] [yaw] [x y z]`. View updates carry no lengths,
 * so this searches the raw 03 list for the view id followed by a state part whose flags hold a position.
 */
export function findStateUpdates(section: Uint8Array, view: number): StateUpdate[] {
  const out: StateUpdate[] = [];
  const lo = view & 0xff, hi = view >> 8;
  for (let i = 0; i + 4 <= section.length; i++) {
    if (section[i] !== lo || section[i + 1] !== hi || section[i + 2] !== 0x01) continue;
    const flags = section[i + 3];
    if (!(flags & 0x08) || (flags & ~0x0e)) continue; // action/yaw/position only, and a position present
    let o = i + 4;
    const u: StateUpdate = { view, offset: i, flags };
    if (flags & 0x02) u.action = section[o++];
    if (flags & 0x04) u.yaw = section[o++];
    if (o + 12 > section.length) continue;
    const dv = new DataView(section.buffer, section.byteOffset + o, 12);
    u.pos = [dv.getFloat32(0, true), dv.getFloat32(4, true), dv.getFloat32(8, true)];
    if (!u.pos.every(Number.isFinite)) continue;
    out.push(u);
    i = o + 11;
  }
  return out;
}

function ascii(b: Uint8Array, at: number, len: number) {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(b[at + i]);
  return s;
}
