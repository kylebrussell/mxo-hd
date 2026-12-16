/**
 * The character creation screen: name, trait, sex, body type and every appearance choice the install's
 * StartingCharacterData.xml and library.rsia offer, with the original screen's wording from stringtable_client, and a
 * live preview through the select-screen avatars (the caller draws `preview(rsi)`). A DOM panel, self-styled.
 *
 * Skin tone and tattoos are sent and stored but the Stage 3 character assembly doesn't draw them yet, so the preview
 * doesn't change with them (the panel says so).
 */
import { CLOTHING_SLOTS, marginFields, rowDiff, rowFromValues, SKIN_TONES, TATTOOS, type Appearance, type ClothingSlot, type Sex } from './appearance';
import type { CreationData, LabelKey } from './creation-data';
import { RSI_KEYS, packRsi } from './rsi-pack';

export interface CreateRequest { handle: string; first: string; last: string; background: string; trait: number; appearance: Appearance }

/** For scripts and e2e runs: a request from loose options (anything left out takes the sex's default). */
export interface CreateOptions {
  handle: string; first?: string; last?: string; background?: string; trait?: number;
  sex?: Sex;
  /** A BODY descriptor, or small/muscular/big, slender/athletic/heavy. */
  body?: number | string;
  head?: number; hair?: number; hairColor?: number; skinTone?: number; tattoo?: number; facialDetail?: number; facialDetailColor?: number;
  /** GOIDs per slot (0 = none). */
  clothes?: Partial<Record<ClothingSlot, number>>;
}

const BODY_WORDS: Record<string, string> = { slender: 'small', athletic: 'muscular', heavy: 'big', small: 'small', muscular: 'muscular', big: 'big' };
export const HANDLE_RULE = /^[A-Za-z0-9]{3,31}$/;

export function createRequest(d: CreationData, o: CreateOptions): CreateRequest {
  const sex = o.sex ?? 'male';
  const c = d.catalog, opts = c.options(sex);
  const a = c.defaults(sex);
  if (o.body !== undefined) {
    const word = typeof o.body === 'string' ? BODY_WORDS[o.body.toLowerCase()] : undefined;
    const b = typeof o.body === 'number' ? opts.bodies.find((x) => x.value === o.body) : opts.bodies.find((x) => word && x.name.startsWith(word));
    if (!b) throw new Error(`create: no ${sex} body ${o.body}`);
    a.body = b.value;
  }
  for (const k of ['head', 'hair', 'hairColor', 'skinTone', 'tattoo', 'facialDetail', 'facialDetailColor'] as const) if (o[k] !== undefined) a[k] = o[k]!;
  for (const [k, v] of Object.entries(o.clothes ?? {})) a.clothes[k as ClothingSlot] = v ?? 0;
  const bad = c.validate(a);
  if (bad.length) throw new Error('create: ' + bad.join('; '));
  if (!HANDLE_RULE.test(o.handle)) throw new Error('create: handle must be 3 to 31 letters or digits');
  return { handle: o.handle, first: o.first ?? 'Web', last: o.last ?? 'Client', background: o.background ?? 'Made in the browser client', trait: o.trait ?? d.traits[0].id, appearance: a };
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** What a creation sent: the 0c fields, the look's RSI (13 bytes hex) and the rsivalues row it should become. */
export function describeRequest(d: CreationData, r: CreateRequest) {
  return { sex: r.appearance.sex, appearance: r.appearance, margin: marginFields(r.appearance, d.catalog), rsi: hex(d.catalog.rsi(r.appearance)), row: rowFromValues(d.catalog.rsiValues(r.appearance)), rowKeys: RSI_KEYS };
}

/**
 * The created character against the server: its rsivalues row (dev /dev/rsi) and the self view's RSIDescription.
 * `knownServerMapping`: every difference from the install's look is in body or face, where mxo-hd's newrsiIDs.csv
 * maps descriptors to other ordinals than library.rsia (tools/probe-starting.ts).
 */
export function compareCreated(expectedRow: readonly number[], serverRow: readonly number[] | null, selfRsi: string | null) {
  const rowRsi = serverRow ? hex(packRsi(serverRow)) : null;
  const diff = serverRow ? rowDiff(expectedRow, serverRow) : null;
  return {
    serverRow, rowRsi, selfRsi,
    selfMatchesRow: !!rowRsi && !!selfRsi && rowRsi.startsWith(selfRsi.slice(0, 26)),
    diff, matchesInstall: !!diff && diff.length === 0,
    knownServerMapping: !!diff && diff.every((x) => x.field === 'body' || x.field === 'face'),
  };
}

// ---------------------------------------------------------------- the panel

const CSS = `
.mxo-create { position: fixed; top: 8px; right: 8px; z-index: 30; width: 380px; max-height: calc(100vh - 16px); overflow: auto; box-sizing: border-box;
  background: rgba(2, 12, 6, .9); border: 1px solid #2a4; border-radius: 6px; padding: 10px 12px 12px; color: #cfe;
  font: 12px/1.35 ui-monospace, Consolas, monospace; box-shadow: 0 0 24px rgba(0, 255, 120, .08); }
.mxo-create h2 { font-size: 11px; letter-spacing: .12em; color: #7f7; margin: 12px 0 5px; font-weight: normal; border-bottom: 1px solid #1d3b26; padding-bottom: 2px; }
.mxo-create h2:first-child { margin-top: 0; }
.mxo-create .row { display: flex; align-items: center; gap: 6px; margin: 3px 0; min-height: 22px; }
.mxo-create .row > .k { flex: 0 0 132px; color: #9c9; }
.mxo-create .row > .v { flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px; }
.mxo-create input, .mxo-create select, .mxo-create textarea { background: #061a0c; color: #dfe; border: 1px solid #2c5a3a; border-radius: 3px; font: inherit; padding: 2px 5px; min-width: 0; }
.mxo-create input, .mxo-create select { flex: 1; }
.mxo-create textarea { width: 100%; box-sizing: border-box; height: 38px; resize: vertical; }
.mxo-create button { background: #0a2412; color: #cfe; border: 1px solid #2f6b42; border-radius: 3px; font: inherit; padding: 2px 8px; cursor: pointer; }
.mxo-create button:hover:not(:disabled) { border-color: #6f6; color: #fff; }
.mxo-create button:disabled { opacity: .45; cursor: default; }
.mxo-create .seg { display: flex; gap: 4px; flex: 1; }
.mxo-create .seg button { flex: 1; }
.mxo-create .seg button.on { background: #1c5a2c; border-color: #7f7; color: #fff; }
.mxo-create .step { flex: 0 0 22px; padding: 2px 0; }
.mxo-create .val { flex: 1; min-width: 0; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #e8ffe8; }
.mxo-create .n { flex: 0 0 44px; text-align: right; color: #6a8; font-size: 11px; }
.mxo-create .note { color: #6a8; font-size: 11px; margin: 2px 0 0 138px; }
.mxo-create .desc { color: #8ab; font-size: 11px; margin: 2px 0 4px; min-height: 2.6em; }
.mxo-create .foot { display: flex; gap: 6px; margin-top: 12px; }
.mxo-create .foot .go { margin-left: auto; background: #145a26; border-color: #7f7; }
.mxo-create .status { margin-top: 6px; color: #9b9; min-height: 1.3em; white-space: pre-wrap; }
.mxo-create .status.err { color: #fc6; }
.mxo-create .rsi { color: #496; font-size: 10px; margin-top: 4px; word-break: break-all; }
`;

export interface CreatePanelOptions {
  data: CreationData;
  hosted?: boolean;
  training?: boolean;
  /** Draw the look (13 RSI bytes) somewhere: play.ts shows it as the select screen's only avatar. */
  preview?: (rsi: Uint8Array, a: Appearance) => void;
  onCreate: (r: CreateRequest, train: boolean) => Promise<unknown>;
  onCancel?: () => void;
}

export class CreatePanel {
  readonly el: HTMLElement;
  appearance: Appearance;
  private names = { handle: '', first: 'Web', last: 'Client', background: 'Made in the browser client', trait: 0 };
  private busy = false;
  private editingLook = false;
  private status = '';
  private statusErr = false;
  private previewTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private o: CreatePanelOptions) {
    if (!document.getElementById('mxo-create-css')) {
      const s = document.createElement('style');
      s.id = 'mxo-create-css'; s.textContent = CSS;
      document.head.append(s);
    }
    this.el = document.createElement('div');
    this.el.className = 'mxo-create';
    if (o.hosted) this.names.first = this.names.last = this.names.background = '';
    this.names.trait = o.data.traits[0]?.id ?? 308;
    this.appearance = o.data.catalog.defaults('male');
    this.render();
    this.sendPreview(true);
  }

  private get d() { return this.o.data; }
  private L(k: LabelKey) { return this.d.label(k); }
  private get opts() { return this.d.catalog.options(this.appearance.sex); }

  setSex(sex: Sex) {
    if (sex === this.appearance.sex) return;
    this.appearance = this.d.catalog.defaults(sex);
    this.changed();
  }

  /** Replaces the look (scripted use); invalid fields are kept and reported by validate. */
  set(a: Appearance) { this.appearance = structuredClone(a); this.changed(); }

  randomize() {
    const o = this.opts, a = this.appearance, c = this.d.catalog;
    const r = <T>(l: T[]) => l[Math.floor(Math.random() * l.length)];
    a.body = r(o.bodies).value; a.head = r(o.heads).value; a.hair = r(o.hairs).value;
    a.hairColor = Math.floor(Math.random() * c.hairColors(a)); a.skinTone = Math.floor(Math.random() * SKIN_TONES); a.tattoo = Math.floor(Math.random() * TATTOOS);
    a.facialDetail = r(o.facial).value; a.facialDetailColor = Math.floor(Math.random() * c.facialColors(a));
    for (const s of CLOTHING_SLOTS) {
      const so = o.clothing[s];
      const pool = [...(so.required ? [] : [0]), ...so.items.map((i) => i.goid)];
      a.clothes[s] = pool.length ? r(pool) : 0;
    }
    this.changed();
  }

  private changed() {
    const a = this.appearance, c = this.d.catalog;
    a.hairColor = Math.min(a.hairColor, c.hairColors(a) - 1);
    a.facialDetailColor = Math.min(a.facialDetailColor, c.facialColors(a) - 1);
    this.render();
    this.sendPreview();
  }

  private sendPreview(now = false) {
    if (!this.o.preview) return;
    clearTimeout(this.previewTimer);
    const go = () => { try { this.o.preview!(this.d.catalog.rsi(this.appearance), structuredClone(this.appearance)); } catch { /* preview is best effort */ } };
    if (now) go(); else this.previewTimer = setTimeout(go, 80);
  }

  request(): CreateRequest { return { ...this.names, appearance: structuredClone(this.appearance) }; }

  finishTraining() { this.o.training = false; }

  private async submit(train = false) {
    const bad = this.d.catalog.validate(this.appearance);
    if (this.o.hosted && [this.names.first, this.names.last, this.names.background].some((s) => /[^ -~]/.test(s))) {
      bad.unshift('Use English letters, numbers and standard punctuation, without line breaks.');
    }
    if (!HANDLE_RULE.test(this.names.handle)) bad.unshift(`${this.L('handle')}: 3 to 31 letters or digits`);
    if (bad.length) {
      if (this.o.hosted && !HANDLE_RULE.test(this.names.handle)) {
        if (this.editingLook) { this.editingLook = false; this.render(); }
        this.el.querySelector<HTMLInputElement>('[data-f="handle"]')?.focus();
      }
      this.say(bad.join('\n'), true);
      return;
    }
    this.busy = true; this.say('Creating character…'); this.render();
    let rename = false;
    try {
      await this.o.onCreate(this.request(), train);
      this.say('created');
    } catch (e) {
      const message = (e as Error).message;
      rename = !!this.o.hosted && /character reservation refused/i.test(message);
      if (rename) this.editingLook = false;
      this.say(!this.o.hosted ? message : rename
        ? 'That handle is unavailable. Choose another and try again.'
        : 'Couldn’t enter the world. Check your character list before trying again.', true);
    } finally {
      this.busy = false;
      this.render();
      if (rename) {
        const handle = this.el.querySelector<HTMLInputElement>('[data-f="handle"]');
        handle?.focus();
        handle?.select();
      }
    }
  }

  private say(text: string, err = false) {
    this.status = text; this.statusErr = err;
    const s = this.el.querySelector('.status');
    if (s) { s.textContent = text; s.classList.toggle('err', err); }
  }

  // ------------------------------------------------------------ DOM
  private render() {
    const a = this.appearance, o = this.opts, c = this.d.catalog, female = a.sex === 'female';
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.f;
    const hosted = this.o.hosted;
    const scroll = this.el.querySelector('.fields')?.scrollTop ?? 0;
    this.el.replaceChildren();
    const el = hosted ? document.createElement('div') : this.el;
    if (hosted) {
      el.className = 'fields';
      this.el.append(el);
    }
    const h2 = (t: string) => el.appendChild(Object.assign(document.createElement('h2'), { textContent: t }));
    const row = (label: string, ...v: Node[]) => {
      const r = document.createElement('div'); r.className = 'row';
      const k = document.createElement('span'); k.className = 'k'; k.textContent = label;
      const vv = document.createElement('span'); vv.className = 'v'; vv.append(...v);
      if (label || !hosted) r.append(k);
      if (label) {
        vv.querySelector('input,select,textarea')?.setAttribute('aria-label', label);
        for (const b of vv.querySelectorAll<HTMLButtonElement>('button.step')) b.setAttribute('aria-label', b.title + ' ' + label);
      }
      r.append(vv); el.append(r); return r;
    };
    const button = (text: string, on: () => void, cls = '', title = '') => {
      const b = document.createElement('button'); b.textContent = text; b.className = cls; b.title = title; b.disabled = this.busy;
      b.onclick = (e) => { e.preventDefault(); on(); }; return b;
    };
    const seg = (items: { text: string; on: boolean; set: () => void; key?: string }[]) => {
      const s = document.createElement('span'); s.className = 'seg';
      for (const it of items) { const b = button(it.text, it.set, it.on ? 'on' : ''); if (it.key) b.dataset.f = it.key; s.append(b); }
      return s;
    };
    /** A ◀ value ▶ picker over n choices (index i), wrapping around. */
    const stepper = (key: string, i: number, n: number, text: string, set: (i: number) => void) => {
      const val = document.createElement('span'); val.className = 'val'; val.textContent = text; val.title = text;
      const cnt = document.createElement('span'); cnt.className = 'n'; cnt.textContent = n ? `${i + 1}/${n}` : '–';
      const prev = button('◀', () => set((i - 1 + n) % n), 'step', this.L('previous')), next = button('▶', () => set((i + 1) % n), 'step', this.L('next'));
      prev.dataset.f = key + '-'; next.dataset.f = key + '+';
      if (n < 2) { prev.disabled = true; next.disabled = true; }
      return [prev, val, next, cnt];
    };
    const input = (key: 'handle' | 'first' | 'last', max: number) => {
      const i = document.createElement('input'); i.value = this.names[key]; i.maxLength = max; i.dataset.f = key; i.disabled = this.busy;
      i.spellcheck = false; i.autocomplete = 'off';
      if (hosted && key !== 'handle') i.placeholder = 'Optional';
      i.oninput = () => {
        this.names[key] = i.value;
        if (this.statusErr) this.say('');
      };
      return i;
    };

    if (hosted) {
      const title = document.createElement('h2');
      title.textContent = 'Create your character';
      const tabs = document.createElement('div');
      tabs.className = 'seg sections';
      for (const look of [false, true]) {
        const tab = button(look ? 'Appearance' : 'Identity', () => {
          this.editingLook = look;
          el.scrollTop = 0;
          this.render();
        }, this.editingLook === look ? 'on' : '');
        tab.dataset.f = look ? 'look' : 'identity';
        tab.setAttribute('aria-pressed', String(this.editingLook === look));
        tabs.append(tab);
      }
      this.el.prepend(title, tabs);
    } else h2(this.L('name'));
    const identity = () => {
      row(this.L('handle'), input('handle', 31));
      if (hosted) el.append(Object.assign(document.createElement('div'), { className: 'note', textContent: 'Use 3–31 letters or digits. Other players will see this name.' }));
      row(this.L('first'), input('first', 31));
      row(this.L('last'), input('last', 31));
      const sel = document.createElement('select'); sel.dataset.f = 'trait'; sel.disabled = this.busy;
      for (const t of this.d.traits) sel.append(new Option(t.label, String(t.id), false, t.id === this.names.trait));
      const desc = document.createElement('div'); desc.className = 'desc';
      const showDesc = () => { desc.textContent = this.d.traits.find((t) => t.id === this.names.trait)?.description ?? ''; };
      sel.onchange = () => { this.names.trait = Number(sel.value); showDesc(); };
      row(this.L('trait').replace(/:$/, ''), sel);
      showDesc(); el.append(desc);
      const bg = document.createElement('textarea'); bg.value = this.names.background; bg.maxLength = 1023; bg.dataset.f = 'background'; bg.disabled = this.busy;
      if (hosted) bg.placeholder = 'Optional';
      bg.oninput = () => {
        this.names.background = bg.value;
        if (this.statusErr) this.say('');
      };
      row(this.L('background'), bg);
    };
    const random = button(this.L('random'), () => this.randomize());
    const reset = button(this.L('reset'), () => { this.appearance = c.defaults(a.sex); this.changed(); });
    const appearance = () => {
      if (hosted) row('', random, reset);
      h2(this.L('gender'));
      row('', seg([{ text: this.L('male'), on: !female, set: () => this.setSex('male'), key: 'sex-m' }, { text: this.L('female'), on: female, set: () => this.setSex('female'), key: 'sex-f' }]));
      h2(this.L('body'));
      row('', seg(o.bodies.map((b) => {
        const word = (['small', 'muscular', 'big'] as const).find((w) => b.name.startsWith(w));
        return { text: word ? this.L(word) : b.name, on: a.body === b.value, set: () => { a.body = b.value; this.changed(); }, key: 'body-' + b.value };
      })));

      h2(this.L('face'));
      const pick = (key: string, label: string, list: { value: number }[], cur: number, name: (i: number) => string, set: (v: number) => void) => {
        const i = Math.max(0, list.findIndex((x) => x.value === cur));
        return row(label, ...stepper(key, i, list.length, name(i), (j) => { set(list[j].value); this.changed(); }));
      };
      pick('head', this.L('head'), o.heads, a.head, (i) => `${this.L('head')} ${i + 1}`, (v) => { a.head = v; });
      pick('hair', this.L('hair'), o.hairs, a.hair || o.hairs[0]?.value, (i) => `${this.L('hair')} ${i + 1}`, (v) => { a.hair = v; });
      const count = (key: string, label: string, n: number, cur: number, set: (v: number) => void, note?: string) => {
        row(label, ...stepper(key, Math.min(cur, n - 1), n, String(Math.min(cur, n - 1) + 1), (j) => { set(j); this.changed(); }));
        if (note) el.append(Object.assign(document.createElement('div'), { className: 'note', textContent: note }));
      };
      count('haircolor', this.L('hairColor'), c.hairColors(a), a.hairColor, (v) => { a.hairColor = v; });
      count('skin', this.L('skin'), SKIN_TONES, a.skinTone, (v) => { a.skinTone = v; });
      count('tattoo', this.L('tattoo'), TATTOOS, a.tattoo, (v) => { a.tattoo = v; }, 'skin tone and tattoos are not drawn in the preview yet');
      pick('facial', this.L(female ? 'facialDetails' : 'facialHair'), o.facial, a.facialDetail, (i) => (i === 0 ? '—' : String(i)), (v) => { a.facialDetail = v; });
      count('facialcolor', this.L(female ? 'facialDetailsColor' : 'facialHairColor'), c.facialColors(a), a.facialDetailColor, (v) => { a.facialDetailColor = v; });

      h2(this.L('apparel'));
      for (const slot of ['hat', 'glasses', 'shirt', 'coat', 'gloves', 'pants', 'tights', 'shoes'] as ClothingSlot[]) {
        const so = o.clothing[slot];
        if (!so.items.length && !so.required) continue;
        const choices = [...(so.required ? [] : [{ value: 0, label: 'None' }]), ...so.items.map((i) => ({ value: i.goid, label: i.label }))];
        const i = Math.max(0, choices.findIndex((x) => x.value === a.clothes[slot]));
        row(this.L(slot), ...stepper(slot, i, choices.length, choices[i]?.label ?? '—', (j) => { a.clothes[slot] = choices[j].value; this.changed(); }));
      }
    };
    if (!hosted || !this.editingLook) identity();
    if (!hosted || this.editingLook) appearance();
    const foot = document.createElement('div'); foot.className = 'foot';
    if (!hosted) foot.append(random, reset);
    foot.append(button(this.L('cancel'), () => { this.close(); this.o.onCancel?.(); }));
    if (this.o.training && !this.busy) foot.append(button('Skip training', () => void this.submit()));
    foot.append(button(hosted ? (this.busy ? 'Connecting…' : this.o.training ? 'Start training' : 'Create & enter world') : this.L('accept'),
      () => void this.submit(!!this.o.training), 'go'));
    foot.lastElementChild!.setAttribute('data-f', 'accept');
    this.el.append(foot);
    const st = document.createElement('div'); st.className = 'status' + (this.statusErr ? ' err' : ''); st.textContent = this.status; st.setAttribute('role', 'status'); this.el.append(st);
    if (hosted) {
      el.scrollTop = scroll;
      if (focused) this.el.querySelector<HTMLElement>(`[data-f="${focused}"]`)?.focus({ preventScroll: true });
      return;
    }
    const rsi = document.createElement('div'); rsi.className = 'rsi';
    rsi.textContent = `RSI ${hex(c.rsi(a))} · 0c [${marginFields(a, c).join(',')}]`;
    el.append(rsi);
    if (focused) (el.querySelector(`[data-f="${focused}"]`) as HTMLElement | null)?.focus();
  }

  close() { clearTimeout(this.previewTimer); this.el.remove(); }
}
