/**
 * Player details and backgrounds (mxo-hd PlayerHandler.ProcessPlayerGetDetails / ProcessSetBackgroundRequest,
 * PlayerPackets.BuildPlayerDetails / SendPlayerBackground / sendGetBackgroundMessage; docs/CLIENT-ACTIONS.md "Player
 * details" and "Character background saves"). Strings are `<u16 length with the NUL> text 00`, Latin-1.
 *
 *   client 81 92 <CharacterID u32> <name offset u16: 8 or 0> [sized handle]      Info on a player (viewdelveplayerinfo)
 *   server 81 93 <CharacterID u32> <handle off u16 = 29> <Status u32> <first off> <last off> <TraitID u32>
 *                <Alignment u8> <crew off> <faction off> <ConquestPoints u32>, then the strings (0x0c0001f6: none)
 *   server 81 98 <text off u16 = 5> 01 <sized background>                       the public background
 *   client 81 94                                                               your own background, for the editor
 *   server 81 95 <text off u16 = 5> 00 <sized background>
 *   client 81 96 05 00 00 <sized text>        save, inline (under 300 bytes)
 *          81 ab <length u32> <300 u32> 00 00 00, 81 ac 04 00 <n u16> <bytes> …, 81 96 00 00 01   save, longer
 *   server 81 97 <Status u32>                 0 saved, 1 refused ("Background updated successfully." / "… failed.")
 * The server keeps 1024 bytes (characters.background).
 */
export interface PlayerDetails { charId: number; status: number; handle: string; first: string; last: string; trait: number; alignment: number; crew: string | null; faction: string | null; conquest: number }
export type PlayerInfoRecord =
  | { kind: 'details'; details: PlayerDetails }
  | { kind: 'publicBackground'; text: string }
  | { kind: 'ownBackground'; text: string }
  | { kind: 'saved'; ok: boolean; status: number };

export const DETAILS_NOT_FOUND = 0x0c0001f6;
export const BACKGROUND_MAX = 1024;
export const BACKGROUND_CHUNK = 300;

const latin1 = new TextDecoder('latin1');
function sizedAt(b: Uint8Array, at: number): string | null {
  if (!at || at + 2 > b.length) return null;
  const n = b[at] | (b[at + 1] << 8);
  if (n < 1 || at + 2 + n > b.length) return null;
  return latin1.decode(b.subarray(at + 2, at + 2 + n - 1));
}

export function parsePlayerInfo(b: Uint8Array): PlayerInfoRecord | null {
  if (b.length < 2 || b[0] !== 0x81) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o: number) => v.getUint16(o, true), u32 = (o: number) => v.getUint32(o, true);
  switch (b[1]) {
    case 0x93: {
      if (b.length < 29) return null;
      return { kind: 'details', details: {
        charId: u32(2), status: u32(8), handle: sizedAt(b, u16(6)) ?? '', first: sizedAt(b, u16(12)) ?? '', last: sizedAt(b, u16(14)) ?? '',
        trait: u32(16), alignment: b[20], crew: sizedAt(b, u16(21)), faction: sizedAt(b, u16(23)), conquest: u32(25),
      } };
    }
    case 0x98: return b.length >= 5 ? { kind: 'publicBackground', text: sizedAt(b, u16(2)) ?? '' } : null;
    case 0x95: return b.length >= 5 ? { kind: 'ownBackground', text: sizedAt(b, u16(2)) ?? '' } : null;
    case 0x97: return b.length >= 6 ? { kind: 'saved', ok: (u32(2) | 0) < 1, status: u32(2) } : null;
    default: return null;
  }
}

/** The text as the server stores it: Latin-1 (other characters become '?'), no NULs, at most 1024 bytes. */
export function backgroundBytes(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text.replace(/\0/g, '')) { if (out.length >= BACKGROUND_MAX) break; const c = ch.codePointAt(0)!; out.push(c <= 0xff ? c : 0x3f); }
  return new Uint8Array(out);
}
const sized = (bytes: ArrayLike<number>) => [(bytes.length + 1) & 0xff, (bytes.length + 1) >>> 8, ...Array.from(bytes), 0];
const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

/** 81 92: by handle (the server looks it up), with the CharacterID when known. */
export function detailsRecord(handle: string, charId = 0): Uint8Array {
  const name = backgroundBytes(handle);
  return new Uint8Array([0x81, 0x92, ...le32(charId), ...(name.length ? [8, 0, ...sized(name)] : [0, 0])]);
}
export const getBackgroundRecord = () => new Uint8Array([0x81, 0x94]);
/** The records of one save: inline under 300 bytes, else the stock long-string upload then 81 96 00 00 01. */
export function setBackgroundRecords(text: string): Uint8Array[] {
  const b = backgroundBytes(text);
  if (b.length < BACKGROUND_CHUNK) return [new Uint8Array([0x81, 0x96, 5, 0, 0, ...sized(b)])];
  const out = [new Uint8Array([0x81, 0xab, ...le32(b.length), ...le32(BACKGROUND_CHUNK), 0, 0, 0])];
  for (let i = 0; i < b.length; i += BACKGROUND_CHUNK) {
    const part = b.subarray(i, i + BACKGROUND_CHUNK);
    out.push(new Uint8Array([0x81, 0xac, 4, 0, part.length & 0xff, part.length >>> 8, ...part]));
  }
  out.push(new Uint8Array([0x81, 0x96, 0, 0, 1]));
  return out;
}
