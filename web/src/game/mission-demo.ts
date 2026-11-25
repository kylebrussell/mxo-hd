/**
 * Synthetic mission records for the offline HUD preview (hud.html?missions): a Courier-shaped run written the way
 * mxo-hd's builders write them (src/net/mission.ts), stage by stage, so the mission windows can be checked without a
 * server. Nothing here comes from a capture; the texts are the server's own Courier data (mxo-hd, OURS content).
 */
type Rec = string;
function W() {
  const b: number[] = [];
  const w = {
    u8: (v: number) => (b.push(v & 255), w), u16: (v: number) => w.u8(v).u8(v >> 8), u32: (v: number) => w.u16(v & 0xffff).u16(v >>> 16),
    f32: (v: number) => { const d = new DataView(new ArrayBuffer(4)); d.setFloat32(0, v, true); for (let i = 0; i < 4; i++) b.push(d.getUint8(i)); return w; },
    f64: (v: number) => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v, true); for (let i = 0; i < 8; i++) b.push(d.getUint8(i)); return w; },
    s: (t: string) => { w.u16(t.length + 1); for (const c of t) b.push(c.charCodeAt(0) & 255); return w.u8(0); },
    raw: (a: number[]) => (b.push(...a), w),
    hex: (): Rec => b.map((x) => x.toString(16).padStart(2, '0')).join(''),
  };
  return w;
}
const dialog = (img: number, nameId: number, sid: number, flag: number, sp: string, tx: string) =>
  W().u8(0x80).u8(0xa1).u32(img).u32(nameId).u16(0x14).u32(sid).u16(0x14 + 2 + sp.length + 1).u8(1).u8(flag).s(sp).s(tx).hex();
const goal = (id: number, state: number, text: string) => W().u8(0x80).u8(0xa0).u8(id).u16(6).u8(state).s(text).hex();

/** The stages, in order: offers, details, accept, first goals, goal done + item, goals complete, the end. */
export function missionDemo(txn: number): Record<string, Rec[]> {
  const info = W().u8(0x80).u8(0x99).u32(0).u16(txn).u16(0x2f).u16(1).u16(0).u8(1).f32(15800).f32(15800);
  for (let i = 0; i < 9; i++) info.u8(0);
  info.u32(2000).u32(0xb4000031).u32(0x28000cc0).raw(new Array(22).fill(0)).s('Carry a data disk between two Zion couriers.');
  const title = 'Courier', empty = 0x2b + 2 + title.length + 1;
  const brief = W().u8(0x80).u8(0xa3).raw([0x30, 0, 1, 0, 0x95, 0x03, 1, 0, 0, 0, 0, 0, 0, 0, 0x3c, 0]);
  [17900, 495, 3300, 17900, 495, 3300].forEach((v) => brief.f32(v));
  brief.raw([0, 0, 0, 0, 0, 0]).s('Leto has a data disk for another member of our network. Meet Leto, collect the disk, and take it to the next address.');
  return {
    offers: [
      W().u8(0x80).u8(0x95).u32(0).u16(txn).u16(2).u8(0).u8(1).u32(2000).u32(0xb4000031).u32(0x28000cc0).hex(),
      W().u8(0x80).u8(0x96).u16(txn).u16(0).u16(0x0f).u8(1).u32(2000).u8(0).u8(1).s('Welcome to the Matrix').hex(),
      W().u8(0x80).u8(0x96).u16(txn).u16(1).u16(0x0f).u8(1).u32(2000).u8(0).u8(0).s('Courier').hex(),
      W().u8(0x80).u8(0x97).u16(txn).hex(),
    ],
    details: [info.hex()],
    accept: [
      W().u8(0x80).u8(0x9c).u32(0).u16(txn).u16(0x2b).u16(1).u16(3).u8(2).u32(2000).u32(0xb4000031).u32(0x28000cc0).u32(0x26000014).u32(0x28000a70).raw([1, 0, 0]).u16(empty + 3).u16(empty).u8(0).s(title).s('').u16(1).u32(20001).hex(),
      brief.hex(),
      W().u8(0x80).u8(0x9e).u8(0).f64(18100).f64(2545).f64(3500).raw([1, 0, 0, 0, 0x30, 1, 0x50, 0x39]).hex(),
      goal(1, 0, 'Talk to Leto'),
    ],
    floor: [
      dialog(0x28000a70, 0x26000014, 0, 0, '', "I've hacked into the elevator control system. Sending you to the right floor."),
      dialog(0x28000cc0, 0, 0, 0, 'Tyndall', 'Speak to Leto before collecting the disk.'),
    ],
    talk: [goal(1, 1, 'Talk to Leto'), goal(2, 0, 'Get the data disk from Leto')],
    get: [W().u8(0x5e).u16(0x60).u32(6831).u8(0).u16(3).u8(0x82).u16(1).hex(), goal(2, 1, 'Get the data disk from Leto'), dialog(0x28000a70, 0x26000014, 0x2600000c, 1, '', '')],
    end: [
      dialog(0x28000cc0, 0, 0, 0, 'Tyndall', 'The disk arrived safely. Thank you, Preview.'),
      W().u8(0x80).u8(0xa2).u8(0).u16(0).u16(0).u32(412).u32(31500).u32(22000).raw([0, 0, 0, 0, 0, 0]).u8(7).hex(),
      W().u8(0x80).u8(0xe6).u32(22000).u8(2).raw([0, 0, 0]).hex(),
    ],
  };
}
