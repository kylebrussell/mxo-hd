/**
 * 3D world right-click context menu & Target window right-click controller (`client.dll viewcursor.cpp` `0x620a28a0` /
 * `0x620a2d80` / `0x6209a9c0`).
 *
 * Right-clicking an entity or interactive static object on the 3D canvas (or right-clicking `Target_BG` while a target
 * is selected) opens the stock `PopupMenu.uia` (`WorldMenuWindow`) at the cursor with the exact stock actions for that
 * entity:
 *  - Dead NPC corpse: `Search` (`0x01000032` -> `80 c7 <view> <spawn> 05 00` reopens `Container.uia`)
 *  - Living attackable NPC: `Fire!` (`TbFr`, when ranged weapon ready), `Close Combat` (`TbFC`)
 *  - Street mission contact / Mission NPC / Mission object: `Use` / `Talk` / `Get` / `Give` / `Open` / `Hack` / `Take`
 *  - Another player: PvP combat when flagged/dueling, `Details` (`DPIn`), `Send a /tell` (`ChTT`), `Trade`,
 *    `Recruit to Mission` (`MTIT`), `Recruit to Crew` (`CrRc`), `Recruit to Faction` (`FRec`)
 *  - Static Vendor NPC: `Buy` (`0x01000349` -> `80 c8 <mxoId> 02 00`)
 *  - Static Collector NPC: `Talk` (`0x01000031` -> `80 c8 <mxoId> 01 00`)
 *  - Static Hardline booth: opens the stock hardline `PopupMenu.uia`
 *  - Static Elevator panel / Door / Dynamic Subway car: `Use` / `Open` / `Close`
 */
import { following } from './follow'; // [parity] PARITY-GAPS #36
import { giveByDrop, giveDrop } from './give-to-npc'; // [parity] PARITY-GAPS #27
import type { AssetStore } from '../../assets';
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { EntityStore } from '../../game/entities';
import type { AvatarsApi } from '../../game/avatars';
import type { CombatMount } from '../../combat/mount';
import type { SocialMount } from '../s8social/mount';
import type { VendorNpc } from '../s8social/vendor-npcs';
import type { ParityMount } from './mount';
import type { MissionState } from '../../game/missions';
import type { StaticObject, WorldObjectsApi } from '../../world/objects';
import { pickEntity } from '../../combat/mount';
import { corpseOpenRecord } from '../../net/items';
import * as M from '../../net/mission';
import * as G from '../../net/game';
import * as S from '../../net/social';
import { SUBWAY_CAR_GOID } from '../../net/subway';
import { PVP_FLAG } from '../state';
import { DOOR_STATE, PASSABLE } from '../../world/objects';
import { useVendorRecord } from '../s8social/mount';
import { WorldMenuWindow, type WorldMenuEntryInfo } from './world-menu-window';
import {
  buildWorldMenuItems,
  type WorldMenuAction,
  type WorldMenuContext,
  type WorldMenuItem,
  type WorldMenuMissionUse,
  type WorldMenuTarget,
} from './world-menu';

type V3 = [number, number, number];
const POSITION_ABOVE_FLOOR = 95;
/** Street mission contact GOID (`NPC_MissionContact`, `game/missions.ts`). */
const STREET_CONTACT_GOID = 6520;

export interface WorldMenuControllerOptions {
  hud: Hud;
  client: ProxyClient;
  store: () => AssetStore | undefined;
  canvas: HTMLCanvasElement;
  viewProj: () => Float32Array | null | undefined;
  world: EntityStore;
  avatars: () => AvatarsApi | undefined;
  combat: () => CombatMount | undefined;
  social: () => SocialMount | undefined;
  parity: () => ParityMount | undefined;
  missions: () => MissionState | undefined;
  objects: () => WorldObjectsApi | undefined;
  feet: () => V3 | null | undefined;
  inWorld: () => boolean;
  suppressContextMenu: () => boolean;
  openBooth: (d: StaticObject) => Promise<unknown>;
  usePanel: (d: StaticObject) => void;
  useDoorStatic: (d: StaticObject) => void;
  log?: (s: string) => void;
}

type PickedHit =
  | { kind: 'target'; target: WorldMenuTarget; booth?: undefined; vendor?: VendorNpc }
  | { kind: 'booth'; booth: StaticObject };

export interface WorldMenuController {
  readonly open: boolean;
  readonly target: WorldMenuTarget | null;
  readonly window: WorldMenuWindow;
  items(): WorldMenuEntryInfo[];
  clickAction(action: WorldMenuAction): boolean;
  close(): void;
  /** Opens the stock context menu for `target` at screen `(x, y)` (for Target right-click & e2e). */
  openForTarget(target: WorldMenuTarget, x: number, y: number): Promise<boolean>;
  /** Resolves the currently selected HUD target (dynamic or static) to a menu target, if any. */
  currentTarget(): WorldMenuTarget | null;
  /** Returns the current live world position of a dynamic view (matching `projectEntity`). */
  entityPos(view: number): [number, number, number] | null;
  /** Projects a dynamic view to canvas client coordinates (null if behind camera / off-screen). */
  projectEntity(view: number): { x: number; y: number } | null;
  /** Projects a world position to canvas client coordinates (null if behind camera / off-screen). */
  projectWorld(pos: readonly number[], heightOffset?: number): { x: number; y: number } | null;
  /** Triggers the exact canvas right-click pick + menu open at client coordinates `(x, y)`. */
  rightClickAt(x: number, y: number): Promise<boolean>;
  destroy(): void;
}

function projectPoint(
  vp: Float32Array,
  rect: DOMRect,
  p: readonly number[],
): { x: number; y: number } | null {
  const cx = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
  const cy = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
  const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
  if (w <= 1) return null;
  const x = rect.left + ((cx / w) * 0.5 + 0.5) * rect.width;
  const y = rect.top + (0.5 - (cy / w) * 0.5) * rect.height;
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
  return { x, y };
}

export function mountWorldMenu(o: WorldMenuControllerOptions): WorldMenuController {
  const win = new WorldMenuWindow(o.hud, o.store);
  const state = o.hud.state;
  const offs: (() => void)[] = [];

  function entityIsDead(view: number): boolean {
    const wEn = o.world.entities.get(view);
    const hEn = state.entities.get(view);
    if (wEn?.dead) return true;
    if (hEn?.isDead) return true;
    if (hEn?.kind === 'npc' && hEn.health === 0) return true;
    return false;
  }

  function buildTargetForView(view: number): WorldMenuTarget | null {
    const hEn = state.entities.get(view);
    const wEn = o.world.entities.get(view);
    const goid = hEn?.goid ?? wEn?.goid;
    const spawn = hEn?.spawn ?? wEn?.spawn ?? 0;
    const name = hEn?.name ?? wEn?.name ?? `view ${view}`;
    if (goid === undefined && !hEn && !wEn) return null;

    if (goid === SUBWAY_CAR_GOID) {
      return { kind: 'subway-car', view, spawn, name: name || 'Subway' };
    }
    const ms = o.missions();
    const mNpc = ms?.npcs.get(view);
    if (mNpc?.usable) {
      return { kind: 'mission-object', view, spawn, name: mNpc.name || name };
    }
    const kind = hEn?.kind ?? wEn?.kind;
    if (kind === 'player') {
      const conds = hEn?.conditions ?? 0;
      return {
        kind: 'player',
        view,
        spawn,
        name,
        isDead: entityIsDead(view),
        pvp: (conds & PVP_FLAG) !== 0,
        crewId: hEn?.crewId,
        factionId: hEn?.factionId,
        teamId: hEn?.teamId,
      };
    }
    if (kind === 'npc') {
      const isDead = entityIsDead(view);
      const streetContact = goid === STREET_CONTACT_GOID;
      let missionActions: WorldMenuMissionUse[] | undefined;
      if (mNpc && !mNpc.hostile && ms) {
        const acts = ms.actionsFor(mNpc).filter((u): u is WorldMenuMissionUse => u === 'talk' || u === 'get' || u === 'give');
        if (acts.length) missionActions = acts;
      }
      return {
        kind: 'npc',
        view,
        spawn,
        goid: goid ?? 0,
        name,
        isDead,
        streetContact,
        missionActions,
        hostile: mNpc?.hostile,
      };
    }
    return null;
  }

  function buildContext(target: WorldMenuTarget): WorldMenuContext {
    const c = o.combat();
    const soc = o.social();
    const self = state.self;
    const duelHandle = soc?.model.duelOpponent ?? null;
    const duelingWith = duelHandle != null ? (duelHandle & 0xffff) : null;

    let canInviteTeam = false;
    let canRecruitCrew = false;
    let canRecruitFaction = false;
    if (target.kind === 'player') {
      const inMyTeam =
        !!state.team &&
        ([...state.team.members.values()].some((m) => m.toLowerCase() === target.name.toLowerCase()) ||
          (!!target.teamId && target.teamId === state.team.teamId));
      canInviteTeam = !inMyTeam;
      const crew = soc?.model.crew;
      if (crew && (crew.captain === self.charId || crew.firstMate === self.charId) && crew.members.length < 12) {
        canRecruitCrew = true;
      }
      const fac = soc?.model.faction;
      if (fac && self.crewId && fac.master === self.crewId && crew?.captain === self.charId) {
        canRecruitFaction = true;
      }
    }
    return {
      hasRangedWeapon: c?.freeFireSlot !== undefined,
      inFight: !!c?.inFight,
      selfDead: self.isDead,
      selfPvp: self.pvp,
      duelingWith,
      canInviteTeam,
      canRecruitCrew,
      canRecruitFaction,
      canFollow: target.kind === 'player' && !!following.current?.canFollow(target.view),
    };
  }

  function prefillTell(handle: string) {
    const tb = document.querySelector<HTMLElement>('[data-layout="chatToolbar"]');
    if (tb && tb.style.display !== 'none' && getComputedStyle(tb).display !== 'none') {
      tb.querySelector<HTMLElement>('[data-name="ChatTBar_Btn_Chat"]')?.click();
    }
    const input =
      document.querySelector<HTMLInputElement>('[data-name="Chat_Text_Input"] input') ??
      document.querySelector<HTMLInputElement>('.hud-chat-input, input[data-chat-input]');
    if (input) {
      input.value = `/tell ${handle} `;
      input.dispatchEvent(new Event('input')); // [parity] #22 the chat input's parse turns it into "Tell %s>"
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  function execute(target: WorldMenuTarget, item: WorldMenuItem) {
    o.log?.(`worldMenu: ${item.action} (${item.fourcc}) on ${target.kind} "${target.name}"`);
    switch (item.action) {
      case 'search':
        if (target.kind === 'npc' && o.client.open) {
          o.client.rpc(corpseOpenRecord(target.view, target.spawn));
        }
        break;
      case 'fire':
        if (target.kind === 'npc' || target.kind === 'player') {
          if (state.target !== target.view) o.hud.send.target(target.view);
          o.combat()?.act.fire();
        }
        break;
      case 'closeCombat':
        if (target.kind === 'npc' || target.kind === 'player') {
          if (state.target !== target.view) o.hud.send.target(target.view);
          o.combat()?.act.engage();
        }
        break;
      case 'follow': // [parity] #36 (./follow.ts)
        if (target.kind === 'player') following.current?.start(target.view);
        break;
      case 'details':
        if (target.kind === 'player') o.parity()?.playerInfo('details', target.name);
        break;
      case 'tell':
        if (target.kind === 'player') prefillTell(target.name);
        break;
      case 'trade':
        if (target.kind === 'player') {
          if (state.target !== target.view) o.hud.send.target(target.view);
          o.social()?.startTrade();
        }
        break;
      case 'recruitMission':
        if (target.kind === 'player' && o.client.open) {
          o.hud.send.invite(target.name); // [parity] client.dll's refusals and "Mission Team invitation sent." 
        }
        break;
      case 'recruitCrew':
        if (target.kind === 'player' && o.client.open) {
          const so = o.social();
          if (so) so.crew.recruit(target.name); // [parity] with "Crew invitation sent." (0xaa000004)
          else o.client.rpc(S.groupInviteRecord(S.GROUP.crew, target.name, ''));
        }
        break;
      case 'recruitFaction':
        if (target.kind === 'player' && o.client.open) {
          const so = o.social();
          if (so) so.faction.recruit(target.name); // [parity] with "Faction invitation sent." (0x0200009e)
          else o.client.rpc(S.groupInviteRecord(S.GROUP.faction, target.name, ''));
        }
        break;
      case 'buy':
        if (target.kind === 'vendor' && o.client.open) {
          o.client.rpc(useVendorRecord(target.mxoId));
        }
        break;
      case 'talk':
        if (target.kind === 'collector') {
          o.parity()?.useCollector(target.mxoId);
        } else if (target.kind === 'npc') {
          const ms = o.missions();
          const mNpc = ms?.npcs.get(target.view);
          if (mNpc && ms?.ui) ms.ui.interact(mNpc, 'talk');
          else if (o.client.open) o.client.rpc(M.useRecord(target.view, target.spawn, M.USE.talk));
        }
        break;
      case 'get':
      case 'give':
        if (target.kind === 'npc') {
          const ms = o.missions();
          const mNpc = ms?.npcs.get(target.view);
          if (mNpc && ms?.ui) ms.ui.interact(mNpc, item.action);
          else if (o.client.open) o.client.rpc(M.useRecord(target.view, target.spawn, M.USE[item.action]));
        }
        break;
      case 'openObj':
      case 'hack':
      case 'take':
        if (target.kind === 'mission-object') {
          const useName: M.UseName = item.action === 'openObj' ? 'open' : item.action;
          const ms = o.missions();
          const mNpc = ms?.npcs.get(target.view);
          if (mNpc && ms?.ui) ms.ui.interact(mNpc, useName);
          else if (o.client.open) o.client.rpc(M.useRecord(target.view, target.spawn, M.USE[useName]));
        }
        break;
      case 'use':
        if (target.kind === 'subway-car') {
          o.parity()?.useSubwayCar(target.view, target.spawn);
        } else if (target.kind === 'npc' && o.client.open) {
          o.client.rpc(M.useRecord(target.view, target.spawn, M.USE.use));
        } else if (target.kind === 'panel') {
          const st = o.objects()?.byId.get(target.mxoId)?.[0];
          if (st) o.usePanel(st);
        }
        break;
      case 'open':
      case 'close':
        if (target.kind === 'door') {
          const st = o.objects()?.byId.get(target.mxoId)?.[0];
          if (st) o.useDoorStatic(st);
        }
        break;
    }
  }

  function pickAt(clientX: number, clientY: number): PickedHit | null {
    const vp = o.viewProj();
    if (!vp) return null;
    const rect = o.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const now = performance.now();

    const hits: PickedHit[] = [];
    const cands: { id: number; feet: V3; top: number }[] = [];
    const add = (hit: PickedHit, feet: V3, top: number) => {
      const id = hits.length;
      hits.push(hit);
      cands.push({ id, feet, top });
    };

    // 1. Dynamic entities: players, living NPCs, dead corpses, mission objects, subway cars.
    const seenViews = new Set<number>();
    const considerView = (view: number, fallbackPos: V3 | null) => {
      if (view === 2 || seenViews.has(view)) return;
      seenViews.add(view);
      const target = buildTargetForView(view);
      if (!target) return;
      const p = o.combat()?.placement(view, now)?.pos ?? (o.avatars()?.info(view)?.pos as V3 | null) ?? fallbackPos;
      if (!p) return;
      const feet: V3 = [p[0], p[1] - POSITION_ABOVE_FLOOR, p[2]];
      let top: number;
      if (target.kind === 'npc' && target.isDead) {
        top = feet[1] + 65; // corpse on the ground
      } else if (target.kind === 'mission-object') {
        top = feet[1] + 130;
      } else if (target.kind === 'subway-car') {
        top = feet[1] + 240;
      } else {
        top = o.avatars()?.headTop(view) ?? feet[1] + 175;
      }
      add({ kind: 'target', target }, feet, top);
    };
    for (const en of o.world.entities.values()) considerView(en.view, en.pos);
    for (const en of state.entities.values()) considerView(en.view, en.pos);

    const f = o.feet();
    // 2. Static vendor NPCs.
    const soc = o.social();
    if (soc) {
      const vs = f ? soc.vendors.near(f, 3500, 1500) : soc.vendors.all();
      for (const v of vs) {
        add({ kind: 'target', target: { kind: 'vendor', mxoId: v.mxoId, name: v.label }, vendor: v }, v.pos, v.pos[1] + 165);
      }
    }

    // 3. Static collector NPCs.
    const par = o.parity();
    if (par) {
      for (const c of par.collectors()) {
        if (f && (Math.hypot(c.pos[0] - f[0], c.pos[2] - f[2]) > 3500 || Math.abs(c.pos[1] - f[1]) > 1500)) continue;
        add({ kind: 'target', target: { kind: 'collector', mxoId: c.mxoId, name: 'Collector' } }, c.pos, c.pos[1] + 165);
      }
    }

    // 4. Nearby static booths, elevator panels, doors.
    const objs = o.objects();
    if (objs && f) {
      const seenStatic = new Set<number>();
      for (const u of objs.usableNear(f[0], f[1] - POSITION_ABOVE_FLOOR, f[2], 1200, 400)) {
        if (seenStatic.has(u.o.mxoId)) continue;
        seenStatic.add(u.o.mxoId);
        if (u.kind === 'booth') {
          add({ kind: 'booth', booth: u.o }, u.o.pos, u.o.pos[1] + 210);
        } else if (u.kind === 'panel') {
          add({ kind: 'target', target: { kind: 'panel', mxoId: u.o.mxoId, name: 'Elevator' } }, u.o.pos, u.o.pos[1] + 150);
        } else if (u.kind === 'door') {
          const st = objs.doorState(u.o);
          const doorOpen = st != null && st !== DOOR_STATE.closed && PASSABLE.has(st);
          add({ kind: 'target', target: { kind: 'door', mxoId: u.o.mxoId, name: 'Door', doorOpen } }, u.o.pos, u.o.pos[1] + 200);
        }
      }
    }

    const picked = pickEntity(vp, rect.width, rect.height, x, y, cands, 36);
    return picked === undefined ? null : hits[picked];
  }

  async function openForTarget(target: WorldMenuTarget, x: number, y: number): Promise<boolean> {
    const items = buildWorldMenuItems(target, buildContext(target));
    if (!items.length) { win.close(); return false; }
    return win.openAt(target, items, { x, y }, (item) => execute(target, item));
  }

  async function rightClickAt(x: number, y: number): Promise<boolean> {
    if (!o.inWorld() || o.suppressContextMenu()) return false;
    const hit = pickAt(x, y);
    if (!hit) { win.close(); return false; }
    if (hit.kind === 'booth') {
      win.close();
      await o.openBooth(hit.booth);
      return true;
    }
    if (hit.target.kind === 'npc' || hit.target.kind === 'player' || hit.target.kind === 'mission-object' || hit.target.kind === 'subway-car') {
      if (state.target !== hit.target.view) o.hud.send.target(hit.target.view);
    } else if (hit.vendor) {
      o.social()?.targetVendor(hit.vendor);
    }
    return openForTarget(hit.target, x, y);
  }

  function currentTarget(): WorldMenuTarget | null {
    if (state.target != null) return buildTargetForView(state.target);
    if (state.staticTarget) {
      const soc = o.social();
      if (soc?.vendors.byId(state.staticTarget.mxoId)) {
        return { kind: 'vendor', mxoId: state.staticTarget.mxoId, name: state.staticTarget.name };
      }
      const par = o.parity();
      if (par?.collectors().some((c) => c.mxoId === state.staticTarget!.mxoId)) {
        return { kind: 'collector', mxoId: state.staticTarget.mxoId, name: state.staticTarget.name };
      }
    }
    return null;
  }

  // ---- Canvas right-click: never pop the browser menu over the 3D world
  const onCanvasContext = (e: MouseEvent) => {
    e.preventDefault();
    if (!o.inWorld() || o.suppressContextMenu()) return;
    void rightClickAt(e.clientX, e.clientY);
  };
  o.canvas.addEventListener('contextmenu', onCanvasContext);
  offs.push(() => o.canvas.removeEventListener('contextmenu', onCanvasContext));

  // ---- Target.uia right-click: opens the same stock PopupMenu.uia for the selected target
  const onDocContext = (e: MouseEvent) => {
    const targetEl = e.target as Element | null;
    if (!targetEl?.closest('[data-name="Target_Window"]')) return;
    e.preventDefault();
    e.stopPropagation();
    const t = currentTarget();
    if (t) void openForTarget(t, e.clientX, e.clientY);
  };
  document.addEventListener('contextmenu', onDocContext);
  offs.push(() => document.removeEventListener('contextmenu', onDocContext));

  // ---- [parity] #27 a bag item dropped on the 3D view (client.dll drop destination 0 -> 0x621eb790, ./give-to-npc.ts)
  const DRAG_SLOT = 'application/x-mxo-slot'; // ../items/inventory.ts
  const onDragOver = (e: DragEvent) => { if (o.inWorld() && e.dataTransfer?.types.includes(DRAG_SLOT)) e.preventDefault(); };
  const onDrop = async (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes(DRAG_SLOT)) return;
    e.preventDefault();
    const slot = Number(e.dataTransfer.getData(DRAG_SLOT));
    if (!o.inWorld() || !Number.isInteger(slot) || !state.inventory.has(slot)) return;
    const hit = pickAt(e.clientX, e.clientY);
    // Only an NPC (interface 0x31) takes the give path; a player's is the trade request (81 82), not built here
    if (hit?.kind !== 'target' || hit.target.kind !== 'npc') return;
    const ms = o.missions();
    const target = hit.target;
    // the item's name for "You hand over the %s." (the GOB lookup may not be cached yet)
    const goid = state.inventory.get(slot)?.goid ?? 0;
    const name = await o.hud.data.item(goid).then((n) => n.name, () => o.hud.core.named('item', goid).name);
    const sent = giveByDrop(slot, target, {
      missionItem: (s) => ms?.active?.items.get(s),
      npcKey: (view) => { const n = ms?.npcs.get(view); return n && !n.usable ? n.missionKey : null; },
      itemName: () => name,
      str: (id) => o.hud.data.str(id),
      sys: (t) => { state.sys(t); state.changed(); },
      rpc: (b) => { if (o.client.open) o.client.rpc(b); },
    });
    o.log?.(`[parity] bag slot ${slot} dropped on ${target.name}: ${sent ? 'give (66)' : 'refused'}`);
  };
  o.canvas.addEventListener('dragover', onDragOver);
  o.canvas.addEventListener('drop', onDrop);
  offs.push(() => { o.canvas.removeEventListener('dragover', onDragOver); o.canvas.removeEventListener('drop', onDrop); });
  giveDrop.current = { canvas: o.canvas, project: (view) => controller.projectEntity(view), where: (view) => liveEntityPos(view) };
  offs.push(() => { giveDrop.current = null; });

  function liveEntityPos(view: number): V3 | null {
    const now = performance.now();
    const wEn = o.world.entities.get(view);
    const hEn = state.entities.get(view);
    const p = o.combat()?.placement(view, now)?.pos ?? (o.avatars()?.info(view)?.pos as V3 | null) ?? wEn?.pos ?? hEn?.pos;
    return p ? [p[0], p[1], p[2]] : null;
  }

  const controller: WorldMenuController = {
    get open() { return win.open; },
    get target() { return win.target; },
    window: win,
    items: () => win.items(),
    clickAction: (a) => win.clickAction(a),
    close: () => win.close(),
    openForTarget,
    currentTarget,
    entityPos: liveEntityPos,
    projectEntity(view: number) {
      const vp = o.viewProj();
      if (!vp) return null;
      const p = liveEntityPos(view);
      if (!p) return null;
      const feetY = p[1] - POSITION_ABOVE_FLOOR;
      const midY = entityIsDead(view) ? feetY + 30 : feetY + 95;
      return projectPoint(vp, o.canvas.getBoundingClientRect(), [p[0], midY, p[2]]);
    },
    projectWorld(pos: readonly number[], heightOffset = 90) {
      const vp = o.viewProj();
      if (!vp) return null;
      return projectPoint(vp, o.canvas.getBoundingClientRect(), [pos[0], pos[1] + heightOffset, pos[2]]);
    },
    rightClickAt,
    destroy() {
      win.destroy();
      for (const f of offs) f();
      offs.length = 0;
    },
  };
  return controller;
}
