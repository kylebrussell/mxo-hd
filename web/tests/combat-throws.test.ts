import { describe, expect, it } from 'vitest';
import * as N from '../src/net/combat';
import { hex } from '../src/net/protocol';
import { parseViewList } from '../src/net/views';
import { CombatController, HudEvent } from '../src/combat';

// The at-rest special motion record (mxo-hd PR 1200, StealthShieldAbilities.BuildThrow): synthetic bytes laid out as
// the server's writer lays them; no game data.

describe('special motion record (PlayThrow)', () => {
  it('encodes the own-view and observer forms as BuildThrow does', () => {
    // own: 02 00 | 01 20 <ctr> 01 0c <action> <ability u16> <target u32>
    expect(hex(N.encodeSpecialMotion(true, 0x07, 279, N.handleOf(0x2f, 0x22), 0x40))).toBe('0200012007010c4017012f002200');
    expect(hex(N.encodeSpecialMotion(false, 0x08, 130, N.handleOf(0x11, 0x05), 0x5d))).toBe('012008010c5d820011000500');
    expect(hex(N.encodeSpecialMotion(false, 1, 454, 0))).toBe('012001010c40c601' + '00000000');
  });

  it('decodes each form from a view list into a specialMotion event, with its clip', () => {
    for (const [action, ability, clip] of [
      [0x40, 279, 'Aggro_FreeAttackWeaponSMKnifeThrow'], [0x40, 280, 'Aggro_FreeAttackWeaponSMKnifeThrow'],
      [0x5d, 130, 'Aggro_FreeAttackWeaponSMPistolHinderingShot'], [0x60, 454, 'Aggro_FreeAttackWeaponSMRifleDeadlyShot'],
    ] as const) {
      const target = N.handleOf(0x2f, 0x22);
      // Own view (view 2's state part), then an observer's update of the caster's player view 0x15 (goid 12).
      const own = N.encodeSpecialMotion(true, 9, ability, target, action);
      const seen = new Uint8Array([0x15, 0x00, ...N.encodeSpecialMotion(false, 9, ability, target, action)]);
      for (const [list, view] of [[own, 2], [seen, 0x15]] as const) {
        const p = parseViewList(list, { goidOf: (v) => (v === 0x15 ? 12 : undefined) });
        expect(p.errors).toEqual([]);
        const ev = p.events.flatMap((e) => N.combatEventsFromView(e, list));
        expect(ev).toEqual([{ type: 'specialMotion', view, counter: 9, action, name: N.SPECIAL_MOTIONS[action], ability, target }]);
        expect(N.specialMotionClip(action)).toBe(clip);
      }
    }
  });

  it('keeps gunshots and other animation blocks apart from special motions', () => {
    const block = { counter: 1, kind: 1, stance: 0x0c, action: 0x38, ability: 0x0081, target: 5 };
    expect(N.specialMotionOf(block)).toBeUndefined(); // FreeAttackPistol: a gunshot
    expect(N.specialMotionOf({ ...block, action: 0x40, stance: 0x00 })).toBeUndefined(); // not Aggro
    expect(N.specialMotionOf({ ...block, action: 0x40, kind: 0 })).toBeUndefined(); // untargeted
    expect(N.specialMotionOf({ ...block, action: 0x25 })).toBeUndefined(); // a named action (emote / move)
    expect(N.specialMotionOf({ ...block, action: 0x40, ability: 279 })).toEqual({ counter: 1, action: 0x40, name: 'FreeAttackWeaponSMKnifeThrow', ability: 279, target: 5 });
    expect(N.specialMotionOf(undefined)).toBeUndefined();
    expect(N.specialMotionClip(0x38)).toBeUndefined();
  });

  it('names the weapon of each action', () => {
    expect(N.specialMotionWeapon(0x40)).toBe('thrown');
    expect(N.specialMotionWeapon(0x5d)).toBe('pistol');
    expect(N.specialMotionWeapon(0x60)).toBe('rifle');
    expect(N.specialMotionWeapon(0x5a)).toBe('smg');
    expect(N.specialMotionWeapon(0x79)).toBe('dualSmg');
    expect(N.specialMotionWeapon(0x7d)).toBe('thrown');
    expect(N.specialMotionWeapon(0x10)).toBeUndefined();
  });
});

describe('controller: special motions', () => {
  function setup(events: Record<string, string[]>) {
    const played: { e: number; clip: string }[] = [];
    const fx: { id: number; e?: number }[] = [];
    const hud: HudEvent[] = [];
    const NAMES: Record<string, number> = { knife_throw: 0x2800078b, fx_weapon_semiauto_pistol1_muzzle_flash: 0x28000453, fx_weapon_automaticrifle1_muzzle_flash: 0x28000456 };
    const c = new CombatController({
      moves: { move: () => undefined, clipName: () => undefined },
      entities: { entityOfView: (v) => v, entityOfHandle: (h) => h & 0xffff },
      fxNames: { find: (n) => (NAMES[n] !== undefined ? [NAMES[n]] : []) },
      sinks: {
        anim: { play: (e, clip, o) => { played.push({ e, clip }); for (const t of events[clip] ?? []) o?.onEvent?.(t); } },
        fx: { play: (id, o) => { fx.push({ id, e: o.entity }); } },
        hud: { emit: (e) => { hud.push(e); } },
      },
    });
    return { c, played, fx, hud };
  }

  it('plays the knife throw on the caster with the clip-named projectile effect, not as a shot', () => {
    const s = setup({ Aggro_FreeAttackWeaponSMKnifeThrow: ['fx knife_throw', 'mc arm_swoosh'] });
    s.c.view([{ type: 'specialMotion', view: 2, counter: 3, action: 0x40, name: N.SPECIAL_MOTIONS[0x40], ability: 279, target: N.handleOf(11, 9) }]);
    expect(s.played).toEqual([{ e: 2, clip: 'Aggro_FreeAttackWeaponSMKnifeThrow' }]);
    expect(s.fx).toEqual([{ id: 0x2800078b, e: 2 }]);
    expect(s.hud).toEqual([{ type: 'specialMotion', caster: 2, target: 11, action: 0x40, name: 'FreeAttackWeaponSMKnifeThrow', ability: 279, clip: 'Aggro_FreeAttackWeaponSMKnifeThrow' }]);
    expect(s.c.stats.shots).toBe(0);
    expect(s.c.stats.specialMotions).toBe(1);
  });

  it('flashes the weapon class muzzle at each Weapon_Fire key of a gun move', () => {
    const s = setup({
      Aggro_FreeAttackWeaponSMPistolHinderingShot: ['AbilityWeaponAttach', 'WC Weapon_Fire 1 LGun NoHitFX'],
      Aggro_FreeAttackWeaponSMRifleDeadlyShot: ['WC Weapon_Fire 1 RGun NoHitFX'],
    });
    s.c.view([{ type: 'specialMotion', view: 0x15, counter: 1, action: 0x5d, name: N.SPECIAL_MOTIONS[0x5d], ability: 130, target: N.handleOf(11, 9) }]);
    s.c.view([{ type: 'specialMotion', view: 0x15, counter: 2, action: 0x60, name: N.SPECIAL_MOTIONS[0x60], ability: 454, target: N.handleOf(11, 9) }]);
    expect(s.played.map((p) => p.clip)).toEqual(['Aggro_FreeAttackWeaponSMPistolHinderingShot', 'Aggro_FreeAttackWeaponSMRifleDeadlyShot']);
    expect(s.fx).toEqual([{ id: 0x28000453, e: 0x15 }, { id: 0x28000456, e: 0x15 }]);
  });
});

describe('cast-time animation batched with other updates', () => {
  it('reads past the closing view id sendPlayerAnimation leaves inside a section', () => {
    const f = (v: number) => Array.from(new Uint8Array(new Float32Array([v]).buffer));
    // PlayerPackets.sendPlayerAnimation: 02 00 01 28 <ctr> 40 00 29 <anim u32> 00 01 <x y z> 20 9f 1e 20 00 00, then
    // (same flush) an own-view stance update.
    const cast = [0x02, 0x00, 0x01, 0x28, 0x40, 0x40, 0x00, 0x29, 0xa5, 0x00, 0x00, 0x28, 0x00, 0x01, ...f(17449), ...f(495), ...f(3751), 0x20, 0x9f, 0x1e, 0x20, 0x00, 0x00];
    const list = new Uint8Array([...cast, 0x02, 0x00, 0x01, 0x01, 0x0c, 0x00]);
    const p = parseViewList(list, { goidOf: () => undefined });
    expect(p.errors).toEqual([]);
    expect(p.closings).toBe(1);
    expect(p.events.map((e) => e.type === 'update' && e.state && { block: e.state.block?.action, anim: e.state.block?.anim, stance: e.state.stance })).toEqual([
      { block: 0x29, anim: 0x280000a5, stance: undefined }, { block: undefined, anim: undefined, stance: 0x0c },
    ]);
    // Alone at the end of its section (the proxy strips only the list's own closing id).
    const alone = parseViewList(new Uint8Array(cast), { goidOf: () => undefined });
    expect(alone.errors).toEqual([]);
    expect(alone.closings).toBe(1);
    expect(alone.events).toHaveLength(1);
  });
});
