import { describe, expect, it } from 'vitest';
import { uploadStatusId, uploadStr, UPLOAD_STR } from '../src/ui/parity/upload-status';
import { parseStorageStatus } from '../src/net/items';

const rec = (single: number, ability: number, status: number) => {
  const b = new Uint8Array(8);
  b[0] = 0x81; b[1] = 0x18; b[2] = single; b[3] = ability;
  new DataView(b.buffer).setUint32(4, status >>> 0, true);
  return parseStorageStatus(b)!;
};

describe('Upload Status (client.dll 0x621e1650)', () => {
  it('picks the client string for each status', () => {
    expect(uploadStatusId(rec(0, 0, 0x9800000d))).toBe(UPLOAD_STR.none); // hds HardlineBooths.BuildUploadDone
    expect(uploadStatusId(rec(0, 0, 0x0c0002c8))).toBe(UPLOAD_STR.full);
    expect(uploadStatusId(rec(0, 0, 0x0c00029c))).toBe(UPLOAD_STR.failed); // INVALIDINVENTORYTRANSACTION
    expect(uploadStatusId(rec(0, 0, 0x0c0002a7))).toBe(UPLOAD_STR.failed); // INVALIDITEMTYPE
    expect(uploadStatusId(rec(1, 0, 0x8e000085))).toBe(UPLOAD_STR.partial);
    expect(uploadStatusId(rec(1, 0, 0))).toBe(UPLOAD_STR.single); // retail 81 18 01 00 00000000
    expect(uploadStatusId(rec(0, 1, 0))).toBe(UPLOAD_STR.multi);
    expect(uploadStatusId(rec(1, 0, 0x8e000084))).toBe(UPLOAD_STR.single); // another success code
  });

  it('uses the install strings, else the stock text', () => {
    expect(uploadStr(UPLOAD_STR.title)).toBe('Upload Status');
    expect(uploadStr(UPLOAD_STR.none)).toBe('You have no items to upload.');
    expect(uploadStr(UPLOAD_STR.single, (id) => (id === UPLOAD_STR.single ? 'X' : undefined))).toBe('X');
  });
});
