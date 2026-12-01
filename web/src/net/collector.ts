/**
 * Collectors (mxo-hd hds/world/Client/RpcHandlers/CollectorHandler.cs, docs/MISSIONS.md "Azuna's collector exchange").
 * An NPC that takes items for a prize: Azuna takes ten Function Data for her Surveillance; the story collector hands
 * out the Merovingian mission tickets. The records are retail's (Winter Helper captures, client.dll 0x62072fa0 and
 * 0x62176eb6):
 *
 *   client 80 c8 <static id u32> 01 00                         use the collector (static interaction, COLLECTOR)
 *   server 81 15 <session 16> <x f64> <y f64> <z f64> <distance f32> <5 option bytes>    the dialog's place and range
 *   server 81 13 <session 16> <initial> <incomplete> <complete> <closing u32>            the dialog's string ids
 *   server 81 14 <session 16> <set u8> <required u32> <req data u32> <prize u32> <prize data u32> <final u8>
 *                <initial> <incomplete> <complete> <closing u32>     one row of an item set; an empty final row ends the list
 *   client 81 16 <set u8> <prize count u16> [prize indexes]     Accept: exchange that set (fixed prizes: count 0)
 *   server 81 17 <string id u32> <show closing u8>              the dialog is over (1: show the closing text)
 *   client 81 17 00 00 00 00 00                                 Close (the server clears its active collector)
 *
 * The session is a GUID shared by one dialog's records.
 */
type V3 = [number, number, number];

export interface CollectorTexts { initial: number; incomplete: number; complete: number; closing: number }
export interface CollectorOpen { session: string; pos: V3; distance: number; options: number[] }
export interface CollectorRow { session: string; set: number; required: number; reqData: number; prize: number; prizeData: number; final: boolean; texts: CollectorTexts }
export type CollectorRecord =
  | { kind: 'open'; open: CollectorOpen }
  | { kind: 'text'; session: string; texts: CollectorTexts }
  | { kind: 'row'; row: CollectorRow }
  | { kind: 'close'; stringId: number; showClosing: boolean };

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const guid = (b: Uint8Array, at: number) => Array.from(b.subarray(at, at + 16), (x) => x.toString(16).padStart(2, '0')).join('');
const texts = (v: DataView, at: number): CollectorTexts => ({ initial: v.getUint32(at, true), incomplete: v.getUint32(at + 4, true), complete: v.getUint32(at + 8, true), closing: v.getUint32(at + 12, true) });

/** One server collector record, or null. */
export function parseCollector(b: Uint8Array): CollectorRecord | null {
  if (b.length < 2 || b[0] !== 0x81) return null;
  const v = dv(b);
  switch (b[1]) {
    case 0x15: {
      if (b.length < 51) return null;
      const pos: V3 = [v.getFloat64(18, true), v.getFloat64(26, true), v.getFloat64(34, true)];
      return { kind: 'open', open: { session: guid(b, 2), pos, distance: v.getFloat32(42, true), options: Array.from(b.subarray(46, 51)) } };
    }
    case 0x13:
      return b.length < 34 ? null : { kind: 'text', session: guid(b, 2), texts: texts(v, 18) };
    case 0x14:
      if (b.length < 52) return null;
      return { kind: 'row', row: {
        session: guid(b, 2), set: b[18], required: v.getUint32(19, true), reqData: v.getUint32(23, true),
        prize: v.getUint32(27, true), prizeData: v.getUint32(31, true), final: b[35] !== 0, texts: texts(v, 36),
      } };
    case 0x17:
      return b.length < 7 ? null : { kind: 'close', stringId: v.getUint32(2, true), showClosing: b[6] !== 0 };
    default:
      return null;
  }
}

/** Static interaction type COLLECTOR (ObjectInteractionHandler objectTypesStatic, ScenariosCollectorLifecycleParity). */
export const USE_COLLECTOR = 0x01;
export const collectorUseRecord = (staticId: number) =>
  new Uint8Array([0x80, 0xc8, staticId & 0xff, (staticId >>> 8) & 0xff, (staticId >>> 16) & 0xff, (staticId >>> 24) & 0xff, USE_COLLECTOR, 0x00]);
/** Accept: `81 16 <set> <count u16> <prize index u8 …>`; the server's collectors take fixed prizes (count 0). */
export function collectorExchangeRecord(set: number, prizes: readonly number[] = []): Uint8Array {
  return new Uint8Array([0x81, 0x16, set & 0xff, prizes.length & 0xff, (prizes.length >>> 8) & 0xff, ...prizes.map((p) => p & 0xff)]);
}
export const collectorCloseRecord = () => new Uint8Array([0x81, 0x17, 0, 0, 0, 0, 0]);

/** GOB template names of collector NPCs start so (Collector_Story_12_1_Azuna; they carry Vendor/CollectorHiddenTrade). */
export const isCollectorTemplate = (name: string | undefined) => !!name && /^Collector_/i.test(name);
