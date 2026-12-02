/**
 * Session lifecycle records (protocol 04): world changes, the Loading Area, hardline travel, jack-out and logout,
 * elevators. Layouts are from mxo-hd (read-only reference): hds/world/Client/RpcHandlers/TeleportHandler.cs,
 * hds/world/Structures/{HardlineBooths,HardlineRegistration,Elevators}.cs, hds/world/ServerPackets/PlayerPackets.cs,
 * EnviromentPackets.cs, and the HeadlessClient scenarios that drive them (ScenariosDeathReconstruct.cs,
 * ScenariosLaHardlineRegistration.cs, ScenariosHardlines.cs). Opcodes: hds/servertype/CR2/NetworkProtocolHeaders.cs.
 *
 * The world change (every one goes this way: hardline travel, respawn, the Loading Area and back):
 *   server 81 07                     SERVER_LOAD_RPC_RESET: unload the world
 *   client 81 08 00 00 00 00         CLIENT_READY_WORLDCHANGE
 *   server 81 08, packets flagged 0x40 (reset); the transport resets its sequence numbers (the proxy's WorldSession
 *          does that), then [81 09 for the Loading Area] 06 <new world> and the setup RPCs again
 *   client 05                        spawn ready: the self-view creation follows (not in the Loading Area)
 *
 * Jack-out:  client 80 fc 02 -> server jack-out effect on the own view, and 30 s later 80 fd 00 00 00 00 00 00
 *            -> client 80 fe 00 (quit) -> server 80 fd again; the client closes its sessions.
 * Respawn:   client 81 4c -> server [80 fa hardline] 80 fd 00 00 00 00 01 01 -> client 80 fe 01 -> 81 07 ... LA.
 * Booths:    80 c8 <booth> 03 (jack out) | 05 (exit to the LA) | 04 (upload) -> 80 fb <hardline u32> <00|01>
 *            -> client 80 fc 00 | 80 fc 01 -> 80 fd ...; travel: 6c <district> -> 6d list; 81 8e src/dst -> 81 07.
 * Elevators: 80 c8 <panel> 00 00 -> 81 3f <sector u16> <region u16> -> client 81 40 <button u16> (1 = bottom)
 *            -> server moves the player and sends 81 42 ... <region u16> <sector u16> (the ding).
 */

const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const is = (rec: Uint8Array, a: number, b?: number) => rec[0] === a && (b === undefined || rec[1] === b);

// ---------------------------------------------------------------- districts

/**
 * The hardline network's district keys (HardlineRegistration: Margin09 ordinals). 6c, 6d, 80 fa, 80 ff and 81 8e
 * carry the logical key, the server maps it to its district (map) id. The `.hdl` holds the hardlines.
 */
export const DISTRICTS = [
  { logical: 1, map: 1, key: 'slums', name: 'Richland / Westview (Slums)', hdl: 'resource/worlds/final_world/slums_barrens_full.hdl' },
  { logical: 2, map: 2, key: 'downtown', name: 'Downtown', hdl: 'resource/worlds/final_world/downtown/dt_world.hdl' },
  { logical: 3, map: 3, key: 'international', name: 'International', hdl: 'resource/worlds/final_world/international/it.hdl' },
  { logical: 4, map: 12, key: 'large01', name: 'Construct large01', hdl: 'resource/worlds/final_world/constructs/large/large01/large01.hdl' },
  { logical: 5, map: 13, key: 'large02', name: 'Construct large02', hdl: 'resource/worlds/final_world/constructs/large/large02/large02.hdl' },
  { logical: 6, map: 14, key: 'medium01', name: 'Construct medium01', hdl: 'resource/worlds/final_world/constructs/medium/medium01/medium01.hdl' },
  { logical: 7, map: 15, key: 'medium02', name: 'Construct medium02', hdl: 'resource/worlds/final_world/constructs/medium/medium02/medium02.hdl' },
  { logical: 8, map: 16, key: 'medium03', name: 'Construct medium03', hdl: 'resource/worlds/final_world/constructs/medium/medium03/medium03.hdl' },
  { logical: 9, map: 17, key: 'small03', name: 'Construct small03', hdl: 'resource/worlds/final_world/constructs/small/small03/small03.hdl' },
] as const;
export type District = (typeof DISTRICTS)[number];
/** The Loading Area's district id (MxOLocations.LA), as 06 names it. */
export const LOADING_AREA = 901;
export const districtByMap = (map: number) => DISTRICTS.find((d) => d.map === map);
export const districtByLogical = (logical: number) => DISTRICTS.find((d) => d.logical === logical);
/** The district a .metr path belongs to (its .hdl sits next to it with the same stem). */
export const districtOfMetr = (metr: string) => DISTRICTS.find((d) => d.hdl.replace(/\.hdl$/, '.metr') === metr.toLowerCase());

// ---------------------------------------------------------------- client records

/** 81 08 00 00 00 00: CLIENT_READY_WORLDCHANGE, the answer to 81 07 (ScenariosDeathReconstruct sends the 4 zero bytes). */
export const readyWorldChangeRecord = () => new Uint8Array([0x81, 0x08, 0, 0, 0, 0]);
/**
 * 80 fc <mode>: CLIENT_HARDLINE_EXIT_LA_CONFIRM. 02 starts the 30 s jack-out from anywhere; 00 confirms "jack out" at
 * a hardline (after 80 fb … 00); 01 confirms "exit to the Loading Area" (after 80 fb … 01).
 */
export const exitConfirmRecord = (mode: 0 | 1 | 2) => new Uint8Array([0x80, 0xfc, mode]);
export const JACKOUT_START = 2;
/** 80 fe <mode>: CLIENT_EXIT_GAME_FINISH. 00 quits (after the jack-out's 80 fd), 01 goes to the Loading Area. */
export const gameFinishRecord = (mode: 0 | 1) => new Uint8Array([0x80, 0xfe, mode]);
/** 80 ff <district u32> <hardline u32>: CLIENT_LA_SELECT_HARDLINE, leave the Loading Area at a hardline. */
export const laSelectRecord = (logical: number, hardline: number) => new Uint8Array([0x80, 0xff, ...u32(logical), ...u32(hardline)]);
/** 81 8e <source hardline u32> <source district u32> <target hardline u32> <target district u32>: CLIENT_TELEPORT_HL. */
export const hardlineTeleportRecord = (srcHl: number, srcLogical: number, dstHl: number, dstLogical: number) =>
  new Uint8Array([0x81, 0x8e, ...u32(srcHl), ...u32(srcLogical), ...u32(dstHl), ...u32(dstLogical)]);
/** 6c <district u32> <u32 0>: CLIENT_HARDLINE_STATUS_REQUEST, which hardlines of a district the map may show. */
export const hardlineStatusRecord = (logical: number) => new Uint8Array([0x6c, ...u32(logical), ...u32(0)]);
/** 81 40 <button u16>: CLIENT_ELEVATOR_FLOOR, the floor picked on a panel, numbered from 1 at the bottom. */
export const elevatorFloorRecord = (button: number) => new Uint8Array([0x81, 0x40, ...u16(button)]);
/** 81 41: the elevator panel closed without a pick (ClientActionsHandler.CloseElevator). */
export const elevatorCloseRecord = () => new Uint8Array([0x81, 0x41]);

/** Booth uses (HardlineBooths), the use byte of 80 c8 / 80 c7. */
export const BOOTH_USE = { jackOut: 0x03, upload: 0x04, exitToLoadingArea: 0x05, synchronize: 0x08 } as const;
/** Elevator panels are used with use byte 00 (Elevators: retail 80 c8 <panel> 00 00). */
export const PANEL_USE = 0x00;
/** Game object ids: hardline phone booths (HardlineBooths.PhoneBoothType) and elevator panels (Elevators.PanelGoId). */
export const BOOTH_GOID = 592;
export const PANEL_GOID = 6952;

// ---------------------------------------------------------------- server records

/** 81 07 SERVER_LOAD_RPC_RESET: the world is about to change (answer 81 08). */
export const isWorldReset = (rec: Uint8Array) => rec.length >= 2 && is(rec, 0x81, 0x07);
/** 81 08 from the server: the reset is under way (the packets carrying it have the 0x40 flag). */
export const isWorldResetAck = (rec: Uint8Array) => rec.length >= 2 && is(rec, 0x81, 0x08);
/** 81 09: the Loading Area follows (sent in the same list as its 06). */
export const isLoadingAreaTransition = (rec: Uint8Array) => rec.length >= 2 && is(rec, 0x81, 0x09);

/** The district (or construct) id of a 06 world load: u32 at 3 (`06 0e 00 <u32> …`; 901 = the Loading Area). */
export function loadWorldDistrict(rec: Uint8Array): number | null {
  return rec[0] === 0x06 && rec.length >= 7 ? dv(rec).getUint32(3, true) : null;
}

/** 80 fb <hardline u32> <00 jack out | 01 exit to the Loading Area>: the hardline's exit prompt (BuildExitPrompt). */
export function parseExitPrompt(rec: Uint8Array): { hardline: number; toLoadingArea: boolean } | null {
  if (!is(rec, 0x80, 0xfb) || rec.length < 7) return null;
  return { hardline: dv(rec).getUint32(2, true), toLoadingArea: rec[6] === 1 };
}

export type ExitFinish = 'quit' | 'loadingArea' | 'respawn';
/**
 * 80 fd 00 00 00 00 <a> <b> SERVER_JACKOUT_FINISH: 00 00 the jack-out is done (quit with 80 fe 00); 01 00 go to the
 * Loading Area (hardline "exit to LA"); 01 01 respawn after death, to the Loading Area. Both of the latter take 80 fe 01.
 */
export function parseExitFinish(rec: Uint8Array): ExitFinish | null {
  if (!is(rec, 0x80, 0xfd) || rec.length < 8) return null;
  if (rec[6] === 0) return 'quit';
  return rec[7] === 1 ? 'respawn' : 'loadingArea';
}

/** 80 fa <district u32> <hardline u32> <make active u8>: a hardline synchronized (selected) for the character. */
export function parseHardlineSync(rec: Uint8Array): { logical: number; hardline: number; active: boolean } | null {
  if (!is(rec, 0x80, 0xfa) || rec.length < 11) return null;
  const v = dv(rec);
  return { logical: v.getUint32(2, true), hardline: v.getUint32(6, true), active: rec[10] === 1 };
}

/**
 * 6d <district u16> <u16 0> <u16 8 (list offset)> 01 <count u16> then per hardline 00 <id u16> 00 00 00
 * (EnviromentPackets.BuildHardlineStatus): the hardlines of a district the player can travel to.
 */
export function parseHardlineStatus(rec: Uint8Array): { logical: number; hardlines: number[] } | null {
  if (rec[0] !== 0x6d || rec.length < 10) return null;
  const v = dv(rec);
  const logical = v.getUint16(1, true);
  // The u16 at 5 is 8 in every record the server builds; the list descriptor (01, count) always follows it at 7.
  const at = 7;
  if (rec[at] !== 0x01) return null;
  const n = v.getUint16(at + 1, true);
  if (at + 3 + n * 6 > rec.length) return null;
  const hardlines: number[] = [];
  for (let i = 0; i < n; i++) hardlines.push(v.getUint16(at + 3 + i * 6 + 1, true));
  return { logical, hardlines };
}

/** 81 3f <sector u16> <region u16> SERVER_ELEVATOR_PANEL: show the panel of this floor (its TransportSpace region). */
export function parseElevatorPanel(rec: Uint8Array): { sector: number; region: number } | null {
  if (!is(rec, 0x81, 0x3f) || rec.length < 6) return null;
  const v = dv(rec);
  return { sector: v.getUint16(2, true), region: v.getUint16(4, true) };
}

/** 81 42 2a 06 00 22 00 00 00 00 <region u16> <sector u16> (PacketsUtils.BuildElevatorDing): arrived at a floor. */
export function parseElevatorDing(rec: Uint8Array): { region: number; sector: number } | null {
  if (!is(rec, 0x81, 0x42) || rec.length < 14 || rec[2] !== 0x2a || rec[3] !== 0x06) return null;
  const v = dv(rec);
  return { region: v.getUint16(10, true), sector: v.getUint16(12, true) };
}

/** 81 18 <single item u8> <ability code u8> <status u32>: an upload at a hardline finished (HardlineBooths). */
export const isUploadDone = (rec: Uint8Array) => rec.length >= 8 && is(rec, 0x81, 0x18);

/** PlayerPackets.JackoutStartedStringId / JackoutCancelledStringId (2e 07 ... <u32 @13>). */
export const JACKOUT_STARTED_STRING = 0x2e000023;
export const JACKOUT_CANCELLED_STRING = 0x2e000025;
/** 2e 07 (or 2d 07) chat string id: returns the u32 string id at offset 13, or null. */
export function parseChatStringId(rec: Uint8Array): number | null {
  return rec.length >= 17 && (rec[0] === 0x2e || rec[0] === 0x2d) && rec[1] === 0x07 ? dv(rec).getUint32(13, true) : null;
}
/** 2e 07 with JackoutCancelledStringId (0x2e000025): emergency jack-out was aborted (e.g. player moved). */
export const isJackoutCancelled = (rec: Uint8Array) => parseChatStringId(rec) === JACKOUT_CANCELLED_STRING;
