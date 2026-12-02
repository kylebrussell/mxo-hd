/**
 * Monolith.ltp (`resource/Python/Monolith.ltp`) archive reader and `emotes.pyc` action-list extractor.
 *
 * The stock 7.6005 client loads `emotes.pyc` from `Monolith.ltp` at startup (`client.dll 0x626042c0`) and calls
 * `emotes.GetActionList()` (`0x62602550`) to map each server emote action number (`1..239`) to its exact action
 * suffix, which `0x62598de0` combines into `<stance>_emote_<suffix>` (matching either `animations.tbl` or an
 * `ActionSelectionRule` in the Interactive Emotes ILDB `0x3a0002fe`).
 *
 * Archive format (`LTPb`): identical to standard ZIP local file headers, except the 4-byte entry magic is `LTPb`
 * (`4c 54 50 62`) instead of `PK\x03\x04`. Entries are stored (method 0) or raw-deflate compressed (method 8).
 */
import { Reader, inflateRaw } from './bin';

/** Loose install path of the Python archive read by client.dll. */
export const MONOLITH_LTP_PATH = 'resource/Python/Monolith.ltp';

export interface LtpEntry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  data: Uint8Array;
}

const latin1 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
};

/** Parse all `LTPb` local file entries from an `.ltp` archive without decompressing them. */
export function parseLtpEntries(bytes: Uint8Array): LtpEntry[] {
  const r = new Reader(bytes);
  const out: LtpEntry[] = [];
  while (r.remaining >= 30) {
    if (bytes[r.pos] !== 0x4c || bytes[r.pos + 1] !== 0x54 || bytes[r.pos + 2] !== 0x50 || bytes[r.pos + 3] !== 0x62) {
      break;
    }
    r.skip(4); // 'LTPb'
    r.skip(4); // version, flags
    const method = r.u16();
    r.skip(8); // mtime, mdate, crc32
    const compSize = r.u32();
    const uncompSize = r.u32();
    const nameLen = r.u16();
    const extraLen = r.u16();
    const name = latin1(r.bytesAt(nameLen));
    r.skip(extraLen);
    const data = r.bytesAt(compSize);
    out.push({ name, method, compSize, uncompSize, data });
  }
  return out;
}

/** Find and decompress a named entry from an `.ltp` archive (case-insensitive). Returns `null` if absent. */
export async function readLtpEntry(bytes: Uint8Array, name: string): Promise<Uint8Array | null> {
  const want = name.toLowerCase();
  const entry = parseLtpEntries(bytes).find((e) => e.name.toLowerCase() === want);
  if (!entry) return null;
  if (entry.method === 0) return entry.data.slice();
  if (entry.method === 8) return inflateRaw(entry.data);
  throw new Error(`ltp: unsupported compression method ${entry.method} for ${entry.name}`);
}

interface PyCode {
  code: Uint8Array;
  consts: unknown[];
  names: string[];
}

/** Minimal Python 2.3 marshal reader (`emotes.pyc` uses magic `3b f2 0d 0a`, 32-bit code-object fields). */
function readPy23Marshal(r: Reader): unknown {
  const tag = String.fromCharCode(r.u8());
  switch (tag) {
    case 'N': return null;
    case 'F': return false;
    case 'T': return true;
    case 'i': return r.i32();
    case 'I': { r.skip(8); return 0; }
    case 'f': return parseFloat(latin1(r.bytesAt(r.u8())));
    case 's':
    case 'u': {
      const n = r.i32();
      if (n < 0) throw new RangeError(`marshal: negative string length ${n}`);
      return latin1(r.bytesAt(n));
    }
    case '(':
    case '[': {
      const n = r.i32();
      if (n < 0) throw new RangeError(`marshal: negative sequence length ${n}`);
      const arr: unknown[] = new Array(n);
      for (let i = 0; i < n; i++) arr[i] = readPy23Marshal(r);
      return arr;
    }
    case '{': {
      const obj: Record<string, unknown> = {};
      while (r.remaining > 0 && r.bytes[r.pos] !== 0x30) { // '0' sentinel
        const k = readPy23Marshal(r);
        const v = readPy23Marshal(r);
        obj[String(k)] = v;
      }
      if (r.remaining > 0) r.u8(); // consume '0'
      return obj;
    }
    case 'c': {
      r.skip(16); // argcount, nlocals, stacksize, flags (4 x int32)
      const codeTag = String.fromCharCode(r.u8());
      if (codeTag !== 's') throw new Error(`marshal: expected code bytes ('s'), got ${JSON.stringify(codeTag)}`);
      const codeLen = r.i32();
      const code = r.bytesAt(codeLen);
      const consts = readPy23Marshal(r) as unknown[];
      const names = readPy23Marshal(r) as string[];
      readPy23Marshal(r); // varnames
      readPy23Marshal(r); // freevars
      readPy23Marshal(r); // cellvars
      readPy23Marshal(r); // filename
      readPy23Marshal(r); // name
      r.i32();            // firstlineno
      readPy23Marshal(r); // lnotab
      return { code, consts, names } satisfies PyCode;
    }
    default:
      throw new Error(`marshal: unsupported type tag ${JSON.stringify(tag)} at 0x${(r.pos - 1).toString(16)}`);
  }
}

const SINGLE_ACTION_METHODS = new Set(['addEmote', 'addZion', 'addMachines', 'addMerovingian']);
const INTERACTIVE_METHOD = 'addInteractiveEmote';

/**
 * Extract the ordered action suffix table from `emotes.pyc` (`actions[0] === ''`, `actions[1..239]` matching
 * `emotes.GetActionList()` called by `client.dll 0x626042c0` / `0x62602550`).
 */
export function parsePycEmoteActions(pyc: Uint8Array): string[] {
  if (pyc.length < 9) throw new RangeError(`pyc: too short (${pyc.length} bytes)`);
  // 8-byte header: 4-byte Python magic (3b f2 0d 0a for 2.3) + 4-byte mtime.
  const r = new Reader(pyc, 8);
  const mod = readPy23Marshal(r) as PyCode;
  if (!mod || !(mod.code instanceof Uint8Array)) throw new Error('pyc: top-level object is not a code object');

  const { code, consts, names } = mod;
  const actions: string[] = ['']; // EmoteDictionary.__init__: self.actions = ['']
  const stack: unknown[] = [];
  let pc = 0;

  while (pc < code.length) {
    const op = code[pc++];
    const arg = op >= 90 ? (code[pc++] | (code[pc++] << 8)) : 0;
    switch (op) {
      case 1:   // POP_TOP
        stack.pop();
        break;
      case 4:   // DUP_TOP
        stack.push(stack[stack.length - 1]);
        break;
      case 11:  // UNARY_NEGATIVE
        stack.push(-(Number(stack.pop()) || 0));
        break;
      case 83:  // RETURN_VALUE
        pc = code.length;
        break;
      case 89:  // BUILD_CLASS (name, bases, methods -> class)
        stack.splice(Math.max(0, stack.length - 3), 3, undefined);
        break;
      case 90:  // STORE_NAME
      case 97:  // STORE_GLOBAL
        stack.pop();
        break;
      case 100: // LOAD_CONST
        stack.push(consts[arg]);
        break;
      case 101: // LOAD_NAME
      case 116: // LOAD_GLOBAL
        stack.push(names[arg]);
        break;
      case 102: // BUILD_TUPLE
      case 103: // BUILD_LIST
        stack.push(stack.splice(Math.max(0, stack.length - arg), arg));
        break;
      case 105: // LOAD_ATTR in Python 2.3 (0x69; keep attr name for method dispatch on CALL_FUNCTION)
        stack.pop();
        stack.push(names[arg]);
        break;
      case 107: // IMPORT_NAME
        stack.pop(); // fromlist
        stack.push(names[arg]);
        break;
      case 108: // IMPORT_FROM
        stack.push(names[arg]);
        break;
      case 127: // SET_LINENO
        break;
      case 131: { // CALL_FUNCTION
        const nPos = arg & 0xff;
        const nKw = (arg >> 8) & 0xff;
        stack.splice(Math.max(0, stack.length - nKw * 2), nKw * 2);
        const args = stack.splice(Math.max(0, stack.length - nPos), nPos);
        const callee = stack.pop();
        if (typeof callee === 'string') {
          if (SINGLE_ACTION_METHODS.has(callee) && typeof args[1] === 'string') {
            actions.push(args[1]);
          } else if (callee === INTERACTIVE_METHOD && typeof args[1] === 'string' && typeof args[2] === 'string' && typeof args[3] === 'string') {
            actions.push(args[1], args[2], args[3]);
          }
        }
        stack.push(undefined);
        break;
      }
      case 132: { // MAKE_FUNCTION (arg = default count, plus code object)
        stack.splice(Math.max(0, stack.length - (arg + 1)), arg + 1, undefined);
        break;
      }
      default:
        // Any other top-level opcode in a custom/future file: ignore safely if no stack effect expected.
        break;
    }
  }
  return actions;
}
