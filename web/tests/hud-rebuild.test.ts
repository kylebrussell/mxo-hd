import { describe, expect, it } from 'vitest';
import { HudRebuilds } from '../src/ui/uia/rebuild';

/**
 * A stand-in for the .uia HUD's root: like buildUiaHud, a build appends a hidden screen and shows it when it finishes;
 * like UiaHudView.close, closing clears the whole root (innerHTML = '').
 */
function fakeHud() {
  const root: { id: number; visible: boolean }[] = [];
  const gates: (() => void)[] = [];
  let built = 0;
  const closed: [number, boolean][] = [];
  const build = async () => {
    const id = ++built;
    const screen = { id, visible: false };
    root.push(screen);
    await new Promise<void>((r) => gates.push(r));
    screen.visible = true;
    return { id, close(keepArt: boolean) { closed.push([id, keepArt]); root.length = 0; } };
  };
  /** Let every build waiting so far finish, then let the follow-ups start. */
  const finish = async () => { for (let i = 0; i < 5; i++) { gates.splice(0).forEach((g) => g()); await new Promise((r) => setTimeout(r, 0)); } };
  return { root, build, finish, closed, built: () => built };
}

describe('HUD rebuilds', () => {
  it('two toggles before the first build resolves leave exactly one visible screen', async () => {
    const f = fakeHud();
    const first = f.build(); await f.finish();
    const swaps: string[] = [];
    const r = new HudRebuilds(await first, f.build, { leave: (o) => swaps.push('leave ' + o.id), enter: (n) => swaps.push('enter ' + n.id) });
    const a = r.request();
    const b = r.request(); // second toggle while the first rebuild is still building
    const c = r.request();
    await f.finish();
    await Promise.all([a, b, c]);
    expect(f.root.filter((s) => s.visible)).toHaveLength(1);
    expect(f.root).toHaveLength(1);
    expect(r.view.id).toBe(f.root[0].id);
    expect(f.built()).toBe(3); // the first view, the rebuild, and one more for the toggles made during it
    expect(swaps).toEqual(['leave 1', 'enter 2', 'leave 2', 'enter 3']);
  });

  it('a build finishing after destroy closes its own view and keeps nothing on screen', async () => {
    const f = fakeHud();
    const first = f.build(); await f.finish();
    const r = new HudRebuilds(await first, f.build, { leave: () => {}, enter: () => {} });
    const p = r.request();
    r.destroy();
    await f.finish(); await p;
    expect(f.root).toHaveLength(0);
    expect(f.closed).toEqual([[1, true], [2, false]]);
    await r.request();
    expect(f.built()).toBe(2);
  });

  it('destroy with no build running closes the view once', async () => {
    const f = fakeHud();
    const first = f.build(); await f.finish();
    const r = new HudRebuilds(await first, f.build, { leave: () => {}, enter: () => {} });
    r.destroy(); r.destroy();
    expect(f.closed).toEqual([[1, false]]);
  });
});
