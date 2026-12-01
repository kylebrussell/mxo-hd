/**
 * The subway map's records (mxo-hd hds/world/Client/RpcHandlers/SubwayHandler.cs, docs/CLIENT-ACTIONS.md "Subway in
 * detail"; client.dll classes named there):
 *
 *   client 80 c7 <view u16> <spawn u16> 02 00   use a subway car (goid 6568): the server opens the map
 *   server 81 3a <x y z f64>                     open the map at the station's connector
 *   client 81 3d                                 the map is open (the server starts the countdown)
 *   server 81 3e <seconds u8>                    departure countdown; the client starts at 60 and only takes lower values
 *   client 81 3b                                 Cancel, or the countdown reached 0
 *   client 81 3c <world u16> <line u16> <connector u16>   ride to that station (the server reloads the world: 81 07)
 */
export const SUBWAY_CAR_GOID = 6568;
/** The client's own starting value for the countdown. */
export const SUBWAY_DEPARTURE = 60;
/** ObjectInteractionHandler objectTypesDynamic.SUBWAY: retail's generic "use". */
export const SUBWAY_USE = 0x02;

const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];

export const subwayCarUseRecord = (view: number, spawn: number) => new Uint8Array([0x80, 0xc7, ...u16(view), ...u16(spawn), SUBWAY_USE, 0x00]);
export const subwayMapOpenRecord = () => new Uint8Array([0x81, 0x3d]);
export const subwayCancelRecord = () => new Uint8Array([0x81, 0x3b]);
export const subwayPickRecord = (world: number, line: number, connector: number) => new Uint8Array([0x81, 0x3c, ...u16(world), ...u16(line), ...u16(connector)]);

/** 81 3a: the connector position the map opens at, or null. */
export function parseSubwayOpen(rec: Uint8Array): [number, number, number] | null {
  if (rec.length < 26 || rec[0] !== 0x81 || rec[1] !== 0x3a) return null;
  const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  return [dv.getFloat64(2, true), dv.getFloat64(10, true), dv.getFloat64(18, true)];
}

/** 81 3e: seconds to departure, or null. */
export const parseSubwayCountdown = (rec: Uint8Array) => (rec.length >= 3 && rec[0] === 0x81 && rec[1] === 0x3e ? rec[2] : null);

/** The countdown as the map shows it (m:ss). */
export const fmtDeparture = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
