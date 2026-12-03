/**
 * [parity] PARITY-GAPS #23: the "Upload Status" box. client.dll handles every server `81 18` (SingleItemUploaded u8,
 * AbilityCodeUploaded u8, Status u32; docs/CENTRAL-STORAGE.md) at 0x621e1650 by opening a MessageBox (0x6223cfc0) titled
 * "Upload Status" (0xaa00001b) with one OK button:
 *   Status 0x9800000d                          "You have no items to upload." (0x2e000065; the server's answer to a
 *                                              booth Upload with nothing to upload, hds HardlineBooths.BuildUploadDone)
 *   Status 0x0c0002c8 (CENTRALSTORAGEFULL)     "Your upload exceeds the maximum capacity of the code archive." (0x2e000079)
 *   any other error (Status >= 1, signed)      "Item(s) could not be uploaded!" (0x2400010e)
 *   Status 0x8e000085 (PARTIALUPLOAD)          "Only some of your items were successfully uploaded.  Your code archive
 *                                              is probably at maximum capacity." (0x2e00009b)
 *   otherwise (success)                        "Item successfully uploaded!" (0x24000110) with SingleItemUploaded, else
 *                                              "Items successfully uploaded!" (0x2400010f)
 * With AbilityCodeUploaded set the client also queues its tip 0xc60020b9 ("You've just uploaded an ability to Central
 * Storage. …", 0x62238a20 / 0x62238c50); the web has no tips window yet, so the tip is left out.
 */
import { parseStorageStatus } from '../../net/items';
import { confirmBox } from '../s8social/dialogs';
import type { Win, WinHost } from '../s8social/win';

export const UPLOAD_STR = {
  title: 0xaa00001b, single: 0x24000110, multi: 0x2400010f, failed: 0x2400010e,
  none: 0x2e000065, full: 0x2e000079, partial: 0x2e00009b, abilityTip: 0xc60020b9,
} as const;
export const UPLOAD_STATUS = { noItems: 0x9800000d, full: 0x0c0002c8, partial: 0x8e000085 } as const;

const FALLBACK: Record<number, string> = {
  [UPLOAD_STR.title]: 'Upload Status',
  [UPLOAD_STR.single]: 'Item successfully uploaded!',
  [UPLOAD_STR.multi]: 'Items successfully uploaded!',
  [UPLOAD_STR.failed]: 'Item(s) could not be uploaded!',
  [UPLOAD_STR.none]: 'You have no items to upload.',
  [UPLOAD_STR.full]: 'Your upload exceeds the maximum capacity of the code archive.',
  [UPLOAD_STR.partial]: 'Only some of your items were successfully uploaded.  Your code archive is probably at maximum capacity.',
};
type Str = (id: number) => string | undefined;
export const uploadStr = (id: number, str?: Str) => str?.(id) ?? FALLBACK[id] ?? '';

/** The string id client.dll 0x621e1650 picks for an 81 18. */
export function uploadStatusId(r: { single: boolean; status: number }): number {
  const s = r.status >>> 0;
  if (s === UPLOAD_STATUS.noItems) return UPLOAD_STR.none;
  if (s === UPLOAD_STATUS.full) return UPLOAD_STR.full;
  if ((s | 0) >= 1) return UPLOAD_STR.failed;
  if (s === UPLOAD_STATUS.partial) return UPLOAD_STR.partial;
  return r.single ? UPLOAD_STR.single : UPLOAD_STR.multi;
}

/** Opens the box for each 81 18 (a new one each time, as the client does); `shown` keeps what was shown, for checks. */
export class UploadStatusBox {
  readonly shown: { title: string; text: string; status: number; win: Win | null; at: number }[] = [];
  constructor(private host: WinHost, private str: Str) {}

  /** Never consumes the record (the items layer also reads 81 18 for the storage window). */
  onRpc(b: Uint8Array): false {
    const r = parseStorageStatus(b);
    if (!r) return false;
    const entry = { title: uploadStr(UPLOAD_STR.title, this.str), text: uploadStr(uploadStatusId(r), this.str), status: r.status >>> 0, win: null as Win | null, at: performance.now() };
    this.shown.push(entry);
    void confirmBox(this.host, entry.title, entry.text, true, { onOpen: (w) => { entry.win = w; } });
    return false;
  }
}
