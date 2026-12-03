/**
 * The Buddy List (Chat_BuddyList.uia) and the friend / ignore results as client.dll 7.6005 keeps and prints them.
 *
 * The chat manager (0x629ee290) keeps a buddy map (handle -> status, entry +0x1c) and the ignore set; the Buddy List view
 * (view 1) is a tree drawn from them. Everything here is pure, so the HUD (../uia/hud.ts), the state (../state.ts) and the
 * tests share it.
 *
 * Friend results (server 80 d7, handler 0x62255800):
 *   - status < 1 as a signed u32 is success (0x622558a5 `cmp ecx, 1; jge` failure):
 *       0x8e00003b (listed online at login)  -> status 4, group "Online" (0x6288ec2c), no line;
 *       0x8e00003c (listed offline at login) -> status 7, group "Offline" (0x02000150), no line;
 *       anything else (0x8e000084, added)    -> status 7, group "Offline", "Added %s to %s." (0xaa00002b) with "Contacts"
 *                                               (the wide literal at 0x6288f9ac, copied to 0x629ee7c0 at 0x627de5d0).
 *   - failure: "Failed to add %s to group %s." (0xaa00002c) with "Contacts"; 0x0c0002cb (an administrator) uses
 *     0x2e000091 instead. Nothing changes.
 * Presence (80 de -> status 4 with the record's byte 4 as "quiet", 0x6217a546; 80 df -> status 7, 0x6217a5c0), through
 * 0x62256590(name, status, quiet): only for a handle already in the map; the row moves between Online and Offline
 * (0x620605b0 / 0x62060120); unless the handle is ignored, the status changed and quiet is 0, it prints by the new status
 * 1 "%s is online." (0xaa00004b), 4 "%s is in The Matrix." (0xaa00004d), 7 "%s is offline." (0xaa00004c). The server's
 * 80 de carries quiet 0, so a buddy coming online prints "<name> is in The Matrix.".
 * Remove (80 db, 0x62251bf4): "Failed to remove %s from group %s." (0xaa00003a) with "contact list" (0x6288ebcc), unless
 * the handle is in the map and the status is a success: then "Removed %s from %s." (0xaa000039) and the row goes.
 *
 * Ignore results (80 e1, 0x62255bb0): success adds the handle to the set and the row moves to Ignore, "Ignoring %s."
 * (0xaa00003e); failure "Failed to ignore %s." (the wide literal at 0x6288f03c; with no name "Failed to add player to
 * ignore list.", 0xaa000041). The entries sent at login (0x8e00003d) print nothing (0x62255d27).
 * Un-ignore results (80 e3, 0x6225aac4): "Failed to remove %s from group %s." with "Ignore" (0x01000052), unless the
 * handle is in the set and the status is a success: then "Un-ignoring %s." (0xaa000042), the handle leaves the set, and a
 * buddy's status is reset to 0 and set back through 0x62256590 (not quiet), which prints its presence line again.
 * Sending an ignore (0x62253cf0) refuses yourself ("You can't ignore yourself!", 0x6288ecd8) and a handle already on the
 * list ("%s is already on ignore list.", 0xaa000040) without a request.
 *
 * The tree (refresh 0x62060af0): the chat manager's groups (0x62252500: only "Online") as type-1 nodes, then "Offline"
 * (type 3) and "Ignore" (type 2); every group exists even when empty, its text in Text_List_Header (0x629e2300); each
 * handle sits under Ignore when ignored, else under Online or Offline by its status, sorted by name (0x6205fb60).
 * Right-click (`MRDn` -> 0x62061310) opens PopupMenu.uia:
 *   a type-1 group: "Remove" (0x01000054, ChRG -> 0x62251770: no chat service, "Could not remove group %s.", 0xaa000031);
 *   a handle under Online: "Tell" (0xaa00005b, ChBr), "Ignore" (0x01000052) or "Un-Ignore" (0xaa00005c) (ChIP),
 *     "Remove" (ChRP); "Move to..." lists the other type-1 groups, and there are none;
 *   a handle under Offline: "Ignore" (ChIP), "Remove" (ChRP);
 *   a handle under Ignore: "Un-Ignore" (ChIP).
 * Double-click a handle (`MLDC`) and Tell (0x620602a0) put "/t <name> " in the chat input.
 */

export const BUDDY_STR = {
  added: 0xaa00002b,
  addFailed: 0xaa00002c,
  addFailedAdmin: 0x2e000091,
  removed: 0xaa000039,
  removeFailed: 0xaa00003a,
  online: 0xaa00004b,
  offline: 0xaa00004c,
  matrix: 0xaa00004d,
  ignoring: 0xaa00003e,
  ignoreFailedNoName: 0xaa000041,
  alreadyIgnored: 0xaa000040,
  unignoring: 0xaa000042,
  groupRemoveFailed: 0xaa000031,
  offlineGroup: 0x02000150,
  ignoreGroup: 0x01000052,
  tell: 0xaa00005b,
  ignore: 0x01000052,
  unignore: 0xaa00005c,
  remove: 0x01000054,
} as const;

/** English text of the strings above (stringtable_client), for a page or a test without the install's string table. */
export const BUDDY_FALLBACK: Record<number, string> = {
  [BUDDY_STR.added]: 'Added %s to %s.',
  [BUDDY_STR.addFailed]: 'Failed to add %s to group %s.',
  [BUDDY_STR.addFailedAdmin]: 'Failed to add %s to group %s.  Administrative users cannot be added to the buddy lists of non-administrative users.',
  [BUDDY_STR.removed]: 'Removed %s from %s.',
  [BUDDY_STR.removeFailed]: 'Failed to remove %s from group %s.',
  [BUDDY_STR.online]: '%s is online.',
  [BUDDY_STR.offline]: '%s is offline.',
  [BUDDY_STR.matrix]: '%s is in The Matrix.',
  [BUDDY_STR.ignoring]: 'Ignoring %s.',
  [BUDDY_STR.ignoreFailedNoName]: 'Failed to add player to ignore list.',
  [BUDDY_STR.alreadyIgnored]: '%s is already on ignore list.',
  [BUDDY_STR.unignoring]: 'Un-ignoring %s.',
  [BUDDY_STR.groupRemoveFailed]: 'Could not remove group %s.',
  [BUDDY_STR.offlineGroup]: 'Offline',
  [BUDDY_STR.ignoreGroup]: 'Ignore',
  [BUDDY_STR.tell]: 'Tell',
  [BUDDY_STR.unignore]: 'Un-Ignore',
  [BUDDY_STR.remove]: 'Remove',
};

/** Wide literals in client.dll's data (not string-table entries). */
export const BUDDY_LITERAL = {
  /** The friend list's group in add results (0x6288f9ac -> 0x629ee7c0). */
  contacts: 'Contacts',
  /** The one chat-manager group (0x6288ec2c, 0x62252500). */
  online: 'Online',
  /** The group named in remove results (0x6288ebcc). */
  contactList: 'contact list',
  /** A refused ignore (0x6288f03c). */
  ignoreFailed: 'Failed to ignore %s.',
  /** Ignoring your own handle (0x6288ecd8). */
  ignoreSelf: "You can't ignore yourself!",
  /** /friend with no name (0x6288eaa8, 0x622513d0). */
  friendEmpty: 'You must specify a name to add to your contact list.',
  /** /friend with your own handle (0x6288ea48). */
  friendSelf: "You can't add yourself to your contacts list!",
  /** /friend with a handle already listed (0x6288ea00). */
  friendAlready: '%s is already in your contact list.',
} as const;

/** Friend / ignore status codes (u32) the client compares against. */
export const BUDDY_CODE = {
  listedOnline: 0x8e00003b,
  listedOffline: 0x8e00003c,
  added: 0x8e000084,
  ignoreStored: 0x8e00003d,
  adminRefused: 0x0c0002cb,
} as const;

/** The buddy map's status values (entry +0x1c): 1 online, 4 online in the Matrix, 7 offline; 0 none yet. */
export const BUDDY_ONLINE = 4;
export const BUDDY_OFFLINE = 7;

/** client.dll's success test on a result: the code as a signed 32-bit number is below 1. */
export const isSuccess = (code: number) => (code | 0) < 1;

export type Str = (id: number) => string | undefined;

/** A stock string with its %s parameters in order. */
export function buddyText(id: number, str: Str | undefined, ...args: string[]): string {
  return fill(str?.(id) ?? BUDDY_FALLBACK[id] ?? '', args);
}
function fill(template: string, args: string[]): string {
  let i = 0;
  return template.replace(/%s/g, () => args[i++] ?? '');
}

export interface Buddy { online: boolean; status?: number }
export type BuddyMap = Map<string, Buddy>;
const statusOf = (b: Buddy) => b.status ?? (b.online ? BUDDY_ONLINE : BUDDY_OFFLINE);
const make = (status: number): Buddy => ({ online: status !== BUDDY_OFFLINE && status !== 0, status });

/** What a buddy record does to the map and the chat (lines in order). */
export interface BuddyRecord {
  kind: 'status' | 'online' | 'offline' | 'removed';
  handle: string;
  /** The u32 result of 80 d7 / 80 db. */
  code?: number;
  /** 80 de's byte 4 (non-zero: no line). */
  quiet?: boolean;
}

/** The presence line 0x62256590 prints for a status, if any. */
function presenceLine(status: number, handle: string, str?: Str): string | null {
  const id = status === 1 ? BUDDY_STR.online : status === BUDDY_ONLINE ? BUDDY_STR.matrix : status === BUDDY_OFFLINE ? BUDDY_STR.offline : 0;
  return id ? buddyText(id, str, handle) : null;
}

/** 0x62256590: set a listed handle's status; the line it prints, if any. */
export function setBuddyStatus(map: BuddyMap, handle: string, status: number, quiet: boolean, ignored: (h: string) => boolean, str?: Str): string | null {
  const b = map.get(handle);
  if (!b) return null;
  const old = statusOf(b);
  map.set(handle, make(status));
  if (ignored(handle) || old === status || quiet) return null;
  return presenceLine(status, handle, str);
}

/** Applies a friend record (80 d7 / 80 de / 80 df / 80 db) as client.dll does; returns the chat lines it prints. */
export function applyBuddyRecord(map: BuddyMap, r: BuddyRecord, ignored: (h: string) => boolean, str?: Str): string[] {
  const out: string[] = [];
  const push = (s: string | null) => { if (s) out.push(s); };
  switch (r.kind) {
    case 'status': {
      const code = r.code ?? 0;
      if (!isSuccess(code)) {
        push(buddyText(code === BUDDY_CODE.adminRefused ? BUDDY_STR.addFailedAdmin : BUDDY_STR.addFailed, str, r.handle, BUDDY_LITERAL.contacts));
        break;
      }
      if (code === BUDDY_CODE.listedOnline) map.set(r.handle, make(BUDDY_ONLINE));
      else if (code === BUDDY_CODE.listedOffline) map.set(r.handle, make(BUDDY_OFFLINE));
      else {
        map.set(r.handle, make(BUDDY_OFFLINE));
        push(buddyText(BUDDY_STR.added, str, r.handle, BUDDY_LITERAL.contacts));
      }
      break;
    }
    case 'online': push(setBuddyStatus(map, r.handle, BUDDY_ONLINE, !!r.quiet, ignored, str)); break;
    case 'offline': push(setBuddyStatus(map, r.handle, BUDDY_OFFLINE, false, ignored, str)); break;
    case 'removed': {
      if (map.has(r.handle) && isSuccess(r.code ?? 0)) {
        map.delete(r.handle);
        push(buddyText(BUDDY_STR.removed, str, r.handle, BUDDY_LITERAL.contactList));
      } else push(buddyText(BUDDY_STR.removeFailed, str, r.handle, BUDDY_LITERAL.contactList));
      break;
    }
  }
  return out;
}

/** Ignore set keyed by lower-case handle (as the HUD state keeps it). */
export type IgnoreMap = Map<string, string>;

/** Applies an 80 e1 (add) / 80 e3 (remove) result; returns the chat lines (and, for a buddy, its presence line). */
export function applyIgnoreRecord(ignored: IgnoreMap, buddies: BuddyMap, r: { add: boolean; handle: string; code: number }, str?: Str): string[] {
  const out: string[] = [];
  const key = r.handle.toLowerCase();
  if (r.add) {
    if (isSuccess(r.code)) {
      ignored.set(key, r.handle);
      if (r.code !== BUDDY_CODE.ignoreStored) out.push(buddyText(BUDDY_STR.ignoring, str, r.handle));
    } else if (r.code !== BUDDY_CODE.ignoreStored) {
      out.push(r.handle ? fill(BUDDY_LITERAL.ignoreFailed, [r.handle]) : buddyText(BUDDY_STR.ignoreFailedNoName, str));
    }
    return out;
  }
  if (!ignored.has(key) || !isSuccess(r.code)) {
    out.push(buddyText(BUDDY_STR.removeFailed, str, r.handle, buddyText(BUDDY_STR.ignoreGroup, str)));
    return out;
  }
  ignored.delete(key);
  out.push(buddyText(BUDDY_STR.unignoring, str, r.handle));
  const name = [...buddies.keys()].find((h) => h.toLowerCase() === key);
  if (name) {
    const old = statusOf(buddies.get(name)!);
    buddies.set(name, { online: false, status: 0 });
    const line = setBuddyStatus(buddies, name, old, false, () => false, str);
    if (line) out.push(line);
  }
  return out;
}

/** 0x62253cf0's local refusal of an ignore, or null to send 80 e0. */
export function ignoreRefusal(handle: string, self: string, ignored: IgnoreMap, str?: Str): string | null {
  if (self && handle.toLowerCase() === self.toLowerCase()) return BUDDY_LITERAL.ignoreSelf;
  if (ignored.has(handle.toLowerCase())) return buddyText(BUDDY_STR.alreadyIgnored, str, handle);
  return null;
}

/**
 * 0x622513d0's local refusal of a buddy add, or null to send 80 d6: an empty name, your own handle (compared without case,
 * 0x62420920) and a handle already in the buddy map (0x6223f2c0) each print a wide literal from "System" and send nothing.
 */
export function friendRefusal(handle: string, self: string, buddies: BuddyMap): string | null {
  const h = handle.trim();
  if (!h) return BUDDY_LITERAL.friendEmpty;
  if (self && h.toLowerCase() === self.toLowerCase()) return BUDDY_LITERAL.friendSelf;
  for (const k of buddies.keys()) if (k.toLowerCase() === h.toLowerCase()) return BUDDY_LITERAL.friendAlready.replace('%s', h);
  return null;
}

// ---------------------------------------------------------------- the tree and its menu

/** Tree group types (node +0x28): 1 a chat-manager group, 2 Ignore, 3 Offline. */
export type GroupType = 1 | 2 | 3;
export interface BuddyGroup { name: string; type: GroupType; rows: { handle: string; online: boolean; ignored: boolean }[] }

/** The tree as the refresh (0x62060af0) builds it: Online, Offline, Ignore, each sorted by name. */
export function buddyTree(buddies: BuddyMap, ignored: IgnoreMap, str?: Str): BuddyGroup[] {
  const isIgnored = (h: string) => ignored.has(h.toLowerCase());
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  const online: string[] = [], offline: string[] = [];
  for (const [h, b] of buddies) if (!isIgnored(h)) (b.online ? online : offline).push(h);
  const ign = [...ignored.values()].sort(byName);
  return [
    { name: BUDDY_LITERAL.online, type: 1, rows: online.sort(byName).map((handle) => ({ handle, online: true, ignored: false })) },
    { name: buddyText(BUDDY_STR.offlineGroup, str), type: 3, rows: offline.sort(byName).map((handle) => ({ handle, online: false, ignored: false })) },
    { name: buddyText(BUDDY_STR.ignoreGroup, str), type: 2, rows: ign.map((handle) => ({ handle, online: !!buddies.get(handle)?.online, ignored: true })) },
  ];
}

export type BuddyAction = 'tell' | 'ignore' | 'unignore' | 'remove' | 'removeGroup';
export interface BuddyMenuItem { action: BuddyAction; fourcc: string; str: number }

/** 0x62061310: the right-click menu for a group header (handle null) or a handle under a group. */
export function buddyMenu(group: GroupType, handle: string | null, isIgnored: boolean): BuddyMenuItem[] {
  const ignoreItem: BuddyMenuItem = isIgnored ? { action: 'unignore', fourcc: 'ChIP', str: BUDDY_STR.unignore } : { action: 'ignore', fourcc: 'ChIP', str: BUDDY_STR.ignore };
  const remove: BuddyMenuItem = { action: 'remove', fourcc: 'ChRP', str: BUDDY_STR.remove };
  if (handle === null) return group === 1 ? [{ action: 'removeGroup', fourcc: 'ChRG', str: BUDDY_STR.remove }] : [];
  if (group === 2) return isIgnored ? [{ action: 'unignore', fourcc: 'ChIP', str: BUDDY_STR.unignore }] : [];
  if (group === 3) return [{ action: 'ignore', fourcc: 'ChIP', str: BUDDY_STR.ignore }, remove];
  return [{ action: 'tell', fourcc: 'ChBr', str: BUDDY_STR.tell }, ignoreItem, remove];
}

/** What Tell and a double-click put in the chat input (0x620602a0: "/t" 0x2e000003, " " 0x2e00002e). */
export const tellPrefill = (handle: string) => `/t ${handle} `;
