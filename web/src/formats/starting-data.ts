/**
 * resource/misc/StartingCharacterData.xml (a loose file in the install, 14.6 KB in 7.6005): what a new character may
 * wear and what it starts with. The creation screen offers the clothing groups; the server (mxo-hd
 * CharacterCreation.StartingClothes, the same lists) accepts only these GOIDs in margin 0c.
 *
 *   <STARTING_CHARACTER_DATA>
 *     <STARTING_PERSONAL_INVENTORY>
 *       <MALE_HAT_OPTIONS selection_required="no">            MALE_/FEMALE_ x HAT GLASSES SHIRT GLOVES COAT PANTS
 *         <INVENTORY_ITEM name="Mclothing_hat_A5_C1">         TIGHTS (female only) SHOES; required: SHIRT PANTS SHOES
 *           <GOID>1030</GOID> <STABILITY>0</STABILITY> <PURITY>3</PURITY> <INVENTORY_SLOT>97</INVENTORY_SLOT>
 *       <TOOLS> INVENTORY_ITEM... (backpack slots 0, 1)
 *     <STARTING_CENTRAL_STORAGE><ABILITY_CODES><ABILITY_CODE name=".."> ABILITY_ID ABILITY_LEVEL STORAGE_SLOT
 *                                                ABILITY_CODE_EQUIPPED (yes/no)
 *     <STARTING_EXPERIENCE>0</STARTING_EXPERIENCE> <STARTING_INFORMATION>1000</STARTING_INFORMATION>
 *
 * The item `name` attributes are labels only and are not reliable: in 7.6005 the two female glasses names are swapped
 * against their GOIDs (the GOB record names agree with the GOIDs). Use the GOID.
 * Inventory slots (the file's own comment): 97 hat, 98 glasses, 99 shirt, 100 gloves, 101 coat, 102 pants,
 * 103 tights, 104 shoes, 105 weapon, 106 hack tool; 0-95 backpack.
 */

export interface StartingItem { name: string; goid: number; stability: number; purity: number; slot: number }
export interface StartingOptions { sex: 'male' | 'female'; kind: string; required: boolean; items: StartingItem[] }
export interface StartingAbility { name: string; id: number; level: number; slot: number; equipped: boolean }
export interface StartingData {
  options: StartingOptions[];
  tools: StartingItem[];
  abilities: StartingAbility[];
  experience: number;
  information: number;
}

export const STARTING_DATA_PATH = 'resource/misc/StartingCharacterData.xml';

export interface XmlNode { tag: string; attrs: Record<string, string>; children: XmlNode[]; text: string }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e] ?? m);

/** A small XML reader (elements, attributes, text; comments, declarations and CDATA handled). Throws on bad nesting. */
export function parseXml(src: string): XmlNode {
  const root: XmlNode = { tag: '', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { stack[stack.length - 1].text += unescape(src.slice(i)); break; }
    if (lt > i) stack[stack.length - 1].text += unescape(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); if (e < 0) throw new Error('xml: unterminated comment'); i = e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt); if (e < 0) throw new Error('xml: unterminated CDATA'); stack[stack.length - 1].text += src.slice(lt + 9, e); i = e + 3; continue; }
    if (src[lt + 1] === '?' || src[lt + 1] === '!') { const e = src.indexOf('>', lt); if (e < 0) throw new Error('xml: unterminated declaration'); i = e + 1; continue; }
    const gt = src.indexOf('>', lt);
    if (gt < 0) throw new Error('xml: unterminated tag');
    const body = src.slice(lt + 1, gt);
    i = gt + 1;
    if (body[0] === '/') {
      const tag = body.slice(1).trim();
      const top = stack.pop();
      if (!top || top.tag !== tag || !stack.length) throw new Error(`xml: </${tag}> closes <${top?.tag ?? ''}>`);
      continue;
    }
    const selfClosing = body.endsWith('/');
    const m = /^([^\s/>]+)/.exec(body);
    if (!m) throw new Error('xml: empty tag');
    const node: XmlNode = { tag: m[1], attrs: {}, children: [], text: '' };
    const re = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    while ((a = re.exec(body.slice(m[1].length)))) node.attrs[a[1]] = unescape(a[3] ?? a[4] ?? '');
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1) throw new Error(`xml: <${stack[stack.length - 1].tag}> not closed`);
  return root;
}

const child = (n: XmlNode | undefined, tag: string) => n?.children.find((c) => c.tag === tag);
const num = (n: XmlNode | undefined, tag: string, dflt = 0) => {
  const t = child(n, tag)?.text.trim();
  const v = t ? Number(t) : NaN;
  return Number.isFinite(v) ? v : dflt;
};
const item = (n: XmlNode): StartingItem => ({ name: n.attrs.name ?? '', goid: num(n, 'GOID'), stability: num(n, 'STABILITY'), purity: num(n, 'PURITY'), slot: num(n, 'INVENTORY_SLOT', -1) });

export function parseStartingData(src: string | Uint8Array): StartingData {
  const text = typeof src === 'string' ? src : new TextDecoder().decode(src);
  const top = child(parseXml(text), 'STARTING_CHARACTER_DATA');
  if (!top) throw new Error('StartingCharacterData: no STARTING_CHARACTER_DATA element');
  const inv = child(top, 'STARTING_PERSONAL_INVENTORY');
  const options: StartingOptions[] = [];
  let tools: StartingItem[] = [];
  for (const g of inv?.children ?? []) {
    const m = /^(MALE|FEMALE)_(\w+)_OPTIONS$/.exec(g.tag);
    if (m) {
      options.push({ sex: m[1] === 'MALE' ? 'male' : 'female', kind: m[2], required: (g.attrs.selection_required ?? '').toLowerCase() === 'yes', items: g.children.filter((c) => c.tag === 'INVENTORY_ITEM').map(item) });
    } else if (g.tag === 'TOOLS') tools = g.children.filter((c) => c.tag === 'INVENTORY_ITEM').map(item);
  }
  const abilities = (child(child(top, 'STARTING_CENTRAL_STORAGE'), 'ABILITY_CODES')?.children ?? []).filter((c) => c.tag === 'ABILITY_CODE').map((c) => ({
    name: c.attrs.name ?? '', id: num(c, 'ABILITY_ID'), level: num(c, 'ABILITY_LEVEL'), slot: num(c, 'STORAGE_SLOT'),
    equipped: (child(c, 'ABILITY_CODE_EQUIPPED')?.text.trim().toLowerCase() ?? '') === 'yes',
  }));
  return { options, tools, abilities, experience: num(top, 'STARTING_EXPERIENCE'), information: num(top, 'STARTING_INFORMATION') };
}
