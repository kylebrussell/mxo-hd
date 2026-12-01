/**
 * The PDA message box: the stock PDAMessageBox.uia (`MB_BG`: MB_Title, MB_Text, MB_TimeoutText, MB_Modal_Indicator,
 * MB_Button_OK / _Yes / _No / _Close) for the server's 81 8c messages, as client.dll shows them.
 *
 * 81 8c (client RPC class at 0x628801fc: SpeakerImageID, StringID, Text, PDA, Transient) is handled at 0x6217e1e0: the
 * text is StringID's client string (else the sized Text), the caption string 0x01000225 "SYSTEM MESSAGES". With PDA
 * set the entry goes to the PDA message list (0x629ec94c, add 0x62218630), and the PDA box (0x620e7ce0) shows it:
 * MB_Title from the caption, MB_Text from the text, MB_TimeoutText only for a timed entry, the OK/Yes/No buttons only
 * when the entry names them, Close always. With Transient set it goes to the compass's transient popup instead. The
 * server's level-up advice (hds PlayerProgression.BuildLevelUpAdvice) is PDA 1, Transient 0, as all three retail
 * 81 8c records (string 0x8000002e).
 */
import type { UiaLayout } from '../../formats/uia';
import { readSized } from '../../net/game';
import { Win, type WinHost } from '../s8social/win';

export const PDA_BOX_LAYOUT = { rid: 0x020000c5, root: 'MB_BG' } as const;
/** "SYSTEM MESSAGES": the caption 0x6217e1e0 gives every 81 8c entry. */
export const PDA_CAPTION = 0x01000225;

export interface PdaMessage { speaker: number; stringId: number; text: string; pda: boolean; transient: boolean }

/** Server 81 8c: `81 8c <SpeakerImageID u32> <StringID u32> <Text offset u16> <PDA u8> <Transient u8> <sized Text>`. */
export function parsePdaMessage(rec: Uint8Array): PdaMessage | null {
  if (rec[0] !== 0x81 || rec[1] !== 0x8c || rec.length < 14) return null;
  const v = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const at = v.getUint16(10, true);
  return {
    speaker: v.getUint32(2, true), stringId: v.getUint32(6, true), pda: rec[12] !== 0, transient: rec[13] !== 0,
    text: (at >= 14 && at < rec.length ? readSized(rec, at)?.text : '') ?? '',
  };
}

/** The PDA entries waiting, front first: what the box shows (the client's list keeps them until closed). */
export class PdaQueue {
  readonly items: { title: string; text: string }[] = [];
  constructor(private str: (id: number) => string | undefined) {}
  /** Takes an 81 8c; true when it was one for the PDA (Transient-only ones are the compass's). */
  push(m: PdaMessage): boolean {
    if (!m.pda) return false;
    const text = (m.stringId ? this.str(m.stringId) : undefined) ?? m.text;
    if (!text) return false;
    this.items.push({ title: this.str(PDA_CAPTION) ?? 'SYSTEM MESSAGES', text });
    return true;
  }
  get front() { return this.items[0] ?? null; }
  /** Close: the next entry, if any. */
  close() { this.items.shift(); return this.front; }
}

/** The box over the queue. */
export class PdaBox {
  win: Win | null = null;
  constructor(private host: WinHost, readonly queue: PdaQueue, private layout: () => Promise<UiaLayout | null>) {}

  onRpc(b: Uint8Array): boolean {
    const m = parsePdaMessage(b);
    if (!m) return false;
    if (this.queue.push(m)) void this.sync();
    return true;
  }

  async sync() {
    const e = this.queue.front;
    if (!e) { this.win?.show(false); return; }
    const l = await this.layout();
    if (!l) return;
    if (!this.win) {
      const w = (this.win = new Win(this.host, 'pda-box', l, [PDA_BOX_LAYOUT.root]));
      for (const n of ['MB_TimeoutText', 'MB_Modal_Indicator', 'MB_Button_OK', 'MB_Button_Yes', 'MB_Button_No']) w.view.show(n, false);
      w.view.onClick('MB_Button_Close', () => { this.queue.close(); void this.sync(); });
    }
    this.win.view.text('MB_Title', e.title);
    this.win.view.text('MB_Text', e.text);
    this.win.show(true);
  }

  /** What the box shows (for checks). */
  shown() {
    if (!this.win?.isOpen) return null;
    const t = (n: string) => this.win!.view.node(n)?.el.textContent?.trim() ?? '';
    return { title: t('MB_Title'), text: t('MB_Text'), queued: this.queue.items.length };
  }
}
