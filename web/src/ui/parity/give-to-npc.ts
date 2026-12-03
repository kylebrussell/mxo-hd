/**
 * [parity] PARITY-GAPS #27 part 2: a bag item dragged onto an NPC in the 3D view (docs/CLIENT-ACTIONS.md "Item requests
 * in detail").
 *
 * client.dll's world drop (destination 0) goes to the trade sender 0x621eb790: a bag slot up to 0x6b dropped on an
 * object that has interface 0x31 (an NPC) takes the give path 0x621eb080 instead of the player trade (`81 82`). That
 * path needs interface 0x25 and the 0x1000035 component on the NPC, and the bag entry's descriptor (the second dword,
 * as `5e` wrote it: element, instance u16, key | 0x80) to have bit 31 set and its low 31 bits equal to the NPC's
 * MissionKey ([[iface 0x25 + 0x54]]). Then it prints "You hand over the %s." (0x60000097, the item's name) and sends
 * `66 <slot u8> <view u16> <spawn u8> 00`, leaving the slot alone until the server's `5f`. Any refusal prints
 * "The NPC will not accept your trade request." (0xb2000014) from the caller (0x621eb81c) and sends nothing.
 */
import type { MissionItem } from '../../net/mission';
import { giveItemToNpc } from '../../net/mission';

export const HAND_OVER = 0x60000097, NPC_REFUSES = 0xb2000014;
/** The last slot 0x621eb790 takes (the bag and the worn slots). */
export const MAX_DROP_SLOT = 0x6b;

/** The descriptor `5e` gave a mission item: element | instance << 8 | (key | 0x80) << 24. */
export const itemDescriptor = (it: Pick<MissionItem, 'element' | 'instance' | 'key'>) =>
  ((it.element & 0xff) | ((it.instance & 0xffff) << 8) | (((it.key & 0x7f) | 0x80) << 24)) >>> 0;

/** 0x621eb167..0x621eb1b0: bit 31 set and the rest equal to the NPC's MissionKey. */
export function npcTakes(descriptor: number | undefined, npcKey: number | null | undefined): boolean {
  if (descriptor == null || npcKey == null) return false;
  return (descriptor & 0x80000000) !== 0 && (descriptor & 0x7fffffff) === npcKey >>> 0;
}

export interface GiveDropHost {
  /** The mission item the bag slot holds (game/missions.ts, from `5e`). */
  missionItem(slot: number): MissionItem | undefined;
  /** The NPC's MissionKey when it is a mission NPC (interfaces 0x25 / 0x1000035), else null. */
  npcKey(view: number): number | null;
  itemName(slot: number): string;
  str(id: number): string | undefined;
  sys(text: string): void;
  rpc(b: Uint8Array): void;
}

/** A bag slot dropped on an NPC: the record sent, or null after the refusal line (or for a slot past 0x6b). */
export function giveByDrop(slot: number, npc: { view: number; spawn: number }, h: GiveDropHost): Uint8Array | null {
  if (slot < 0 || slot > MAX_DROP_SLOT) return null;
  const it = h.missionItem(slot);
  if (!npcTakes(it ? itemDescriptor(it) : undefined, h.npcKey(npc.view))) {
    h.sys(h.str(NPC_REFUSES) ?? 'The NPC will not accept your trade request.');
    return null;
  }
  h.sys((h.str(HAND_OVER) ?? 'You hand over the %s.').replace('%s', h.itemName(slot)));
  const rec = giveItemToNpc(slot, npc.view, npc.spawn);
  h.rpc(rec);
  return rec;
}

/**
 * A bag item dropped on the open Container window (the drop handler's destination 15, 0x620a045b): the source is a bag
 * cell (drag type 3 or 8) with a slot below 0x6b, and 0x621cd740 wants the window's key (0x130, cached from 81 19's u32 at
 * 12) set and the entry's descriptor to have bit 31 set and to match that key in all but the low byte (0x625da3c0; it
 * also asks 0x625da250 about the item's GOID, not traced). Then 0x621d4ee0 sends `81 21 <slot>`; a refusal is silent.
 */
export const containerPutRecord = (slot: number) => new Uint8Array([0x81, 0x21, slot & 0xff]);
export function containerTakes(descriptor: number | undefined, containerKey: number | null | undefined): boolean {
  if (descriptor == null || !containerKey) return false;
  return (descriptor & 0x80000000) !== 0 && ((((descriptor & 0x7fffffff) ^ containerKey) & 0xffffff00) >>> 0) === 0;
}
/** The container drop: the record sent, or null. */
export function putByDrop(slot: number, containerKey: number | null | undefined, item: MissionItem | undefined, rpc: (b: Uint8Array) => void): Uint8Array | null {
  if (slot < 0 || slot >= MAX_DROP_SLOT) return null;
  if (!containerTakes(item ? itemDescriptor(item) : undefined, containerKey)) return null;
  const rec = containerPutRecord(slot);
  rpc(rec);
  return rec;
}

/** For ?e2e: the 3D view's drop target (set by world-menu-controller.ts). */
export const giveDrop: { current: { canvas: HTMLCanvasElement; project(view: number): { x: number; y: number } | null; where?(view: number): number[] | null } | null } = { current: null };
