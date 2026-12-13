import { afterEach, describe, expect, it, vi } from 'vitest';
import * as C from '../src/net/collector';
import { CollectorModel } from '../src/ui/parity/collector-model';

// Synthetic records laid out as hds CollectorHandler builds them (CollectorPosition, CollectorText, CollectorItem, Close).
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const SESSION = Array.from({ length: 16 }, (_, i) => i + 1);
function rec(head: number[], f: (v: DataView, b: Uint8Array) => void, size: number) {
  const b = new Uint8Array(size); b.set(head); b.set(SESSION, 2);
  f(new DataView(b.buffer), b);
  return b;
}
const open = (pos: [number, number, number], distance = 450) => rec([0x81, 0x15], (v) => { pos.forEach((p, i) => v.setFloat64(18 + i * 8, p, true)); v.setFloat32(42, distance, true); }, 51);
const text = (offer: number, closing: number) => rec([0x81, 0x13], (v) => { v.setUint32(18, offer, true); v.setUint32(22, offer, true); v.setUint32(26, offer, true); v.setUint32(30, closing, true); }, 34);
const item = (required: number, prize: number, final = false, set = 0, offer = 0, closing = 0) => rec([0x81, 0x14], (v, b) => {
  b[18] = set; v.setUint32(19, required, true); v.setUint32(27, prize, true); b[35] = final ? 1 : 0;
  v.setUint32(36, offer, true); v.setUint32(40, offer, true); v.setUint32(44, offer, true); v.setUint32(48, closing, true);
}, 52);
const close = (show: boolean) => new Uint8Array([0x81, 0x17, 0, 0, 0, 0, show ? 1 : 0]);

const FUNCTION_DATA = 48150, SURVEILLANCE = 48149, AZUNA: [number, number, number] = [-146195, -55, 50682];
function model(bag: Map<number, number>) {
  const sent: string[] = [];
  let changes = 0;
  const m = new CollectorModel({ send: (b) => sent.push(hex(b)), count: (g) => bag.get(g) ?? 0, changed: () => changes++ });
  return { m, sent, changes: () => changes };
}
function azuna(m: CollectorModel) {
  m.onRpc(open(AZUNA));
  m.onRpc(text(0x040006c3, 0x040006c0));
  for (let i = 0; i < 10; i++) m.onRpc(item(FUNCTION_DATA, i === 0 ? SURVEILLANCE : 0));
  m.onRpc(item(0, 0, true));
}

describe('collector records', () => {
  it('parses the server records and builds the client ones', () => {
    const o = C.parseCollector(open(AZUNA));
    expect(o).toMatchObject({ kind: 'open', open: { pos: AZUNA, distance: 450, options: [0, 0, 0, 0, 0] } });
    expect(C.parseCollector(text(0x040006c3, 0x040006c0))).toMatchObject({ kind: 'text', texts: { initial: 0x040006c3, complete: 0x040006c3, closing: 0x040006c0 } });
    expect(C.parseCollector(item(FUNCTION_DATA, SURVEILLANCE))).toMatchObject({ kind: 'row', row: { set: 0, required: FUNCTION_DATA, prize: SURVEILLANCE, final: false } });
    expect(C.parseCollector(close(true))).toEqual({ kind: 'close', stringId: 0, showClosing: true });
    expect(C.parseCollector(new Uint8Array([0x81, 0x0d, 0]))).toBeNull();
    expect(hex(C.collectorUseRecord(0x2890033d))).toBe('80 c8 3d 03 90 28 01 00'); // ScenariosCollectorLifecycleParity
    expect(hex(C.collectorExchangeRecord(0))).toBe('81 16 00 00 00');
    expect(hex(C.collectorCloseRecord())).toBe('81 17 00 00 00 00 00');
    expect(C.isCollectorTemplate('Collector_Story_12_1_Azuna')).toBe(true);
    expect(C.isCollectorTemplate('Vendor_Item_Alsaud')).toBe(false);
  });
});

describe('collector dialog', () => {
  afterEach(() => { vi.useRealTimers(); });
  it("Azuna: ten Function Data for her Surveillance, Accept only with all ten, the closing text after", () => {
    const bag = new Map([[FUNCTION_DATA, 9]]);
    const { m, sent } = model(bag);
    m.onRpc(open(AZUNA));
    expect(m.isOpen).toBe(false); // not until the final row
    azuna(m);
    expect(m.isOpen).toBe(true);
    expect(m.set()).toMatchObject({ index: 0, prizes: [SURVEILLANCE] });
    expect([...m.set()!.required]).toEqual([[FUNCTION_DATA, 10]]);
    expect(m.text()).toBe(0x040006c3);
    expect(m.ready()).toBe(false);
    expect(m.accept()).toBe(false);
    bag.set(FUNCTION_DATA, 10);
    expect(m.accept()).toBe(true);
    expect(m.accept()).toBe(false); // once
    expect(sent).toEqual(['81 16 00 00 00']);
    m.onRpc(close(true));
    expect(m.isOpen).toBe(false);
    expect(m.closing).toBe(0x040006c0);
    m.dismissClosing();
    expect(m.closing).toBeNull();
  });

  it('Close, a refusal and walking away', () => {
    const { m, sent } = model(new Map());
    azuna(m);
    m.close();
    expect(sent).toEqual(['81 17 00 00 00 00 00']);
    expect(m.isOpen).toBe(false);
    azuna(m);
    m.onRpc(close(false)); // the server refused the exchange: no closing text
    expect(m.isOpen).toBe(false);
    expect(m.closing).toBeNull();
    azuna(m);
    m.checkRange([AZUNA[0] + 300, AZUNA[1], AZUNA[2] + 300]);
    expect(m.isOpen).toBe(true);
    m.checkRange([AZUNA[0] + 400, AZUNA[1], AZUNA[2] + 300]);
    expect(m.isOpen).toBe(false);
    expect(sent.at(-1)).toBe('81 17 00 00 00 00 00');
  });

  it('the story collector: one ticket per set, each with its own text; a click picks the set', () => {
    const { m, sent } = model(new Map());
    m.onRpc(open([0, 0, 0]));
    m.onRpc(text(0x040006e2, 0x04000640));
    for (let i = 0; i < 3; i++) m.onRpc(item(0, 9000 + i, false, i, 0x040006e2 + i, 0x04000640));
    m.onRpc(item(0, 0, true));
    expect(m.view!.sets.map((s) => s.prizes)).toEqual([[9000], [9001], [9002]]);
    expect(m.ready()).toBe(true);
    m.select(2);
    expect(m.text()).toBe(0x040006e4);
    m.accept();
    expect(sent).toEqual(['81 16 02 00 00']);
    m.onRpc(close(true));
    expect(m.closing).toBe(0x04000640);
  });

  it('ignores rows of another session', () => {
    const { m } = model(new Map());
    m.onRpc(open(AZUNA));
    const other = item(FUNCTION_DATA, 0); other[2] ^= 0xff;
    m.onRpc(other);
    m.onRpc(item(0, 0, true));
    expect(m.view!.sets).toEqual([]);
  });

  it('drops an exchange the server never closes, and releasePending does not close', () => {
    vi.useFakeTimers();
    try {
      const bag = new Map([[FUNCTION_DATA, 10]]);
      const sent: string[] = [], said: string[] = [];
      const m = new CollectorModel({ send: (b) => sent.push(hex(b)), count: (g) => bag.get(g) ?? 0, sys: (t) => said.push(t) });
      azuna(m);
      expect(m.accept()).toBe(true);
      expect(sent).toEqual(['81 16 00 00 00']);
      vi.advanceTimersByTime(20000);
      expect(m.exchanging).toBe(false);
      expect(m.isOpen).toBe(true);
      expect(sent).toEqual(['81 16 00 00 00']);
      expect(said).toEqual(['The exchange did not finish.']);

      expect(m.accept()).toBe(true);
      m.releasePending();
      expect(m.exchanging).toBe(false);
      expect(m.isOpen).toBe(true);
      expect(sent).toEqual(['81 16 00 00 00', '81 16 00 00 00']);
      vi.advanceTimersByTime(20000);
      expect(said).toEqual(['The exchange did not finish.']);

      expect(m.accept()).toBe(true);
      m.onRpc(close(false));
      vi.advanceTimersByTime(20000);
      expect(said).toEqual(['The exchange did not finish.']);
      expect(sent.some((s) => s.startsWith('81 17'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
