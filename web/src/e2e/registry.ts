/**
 * The page's named end-to-end checks (`play.html?e2e=<name>`) that run once the world is up, one file each in
 * ./play/<name>.ts, picked up here by import.meta.glob. A new check adds a file and touches no shared list, so
 * independent changes don't edit the same lines of play.ts. Each file's default export gets the HUD, the page log
 * and the play.ts hooks below, and returns its result (with `pass`); play.ts stores it under the check's name and
 * ANDs `pass` into the run's, as the inline dispatch did.
 *
 * The longer checks that drive play.ts's own state (create, items, perf, world, pad, worker, mission, fight,
 * opener, throws, travel, jackout, relog) stay in play.ts.
 */
import type { Hud } from '../ui/index';
import type { parityE2e } from '../ui/parity/e2e';
import type { skipTutorialE2e } from '../ui/uia/skiptutorial-e2e';
import type { compileE2e } from '../ui/s8social/compile-e2e';
import type { portraitE2e } from '../ui/uia/portrait-e2e';
import type { conditionsE2e } from '../ui/uia/conditions-e2e';
import type { pvpE2e } from '../ui/s8social/pvp-e2e';
import type { pdaE2e } from '../ui/parity/pda-e2e';
import type { WorldMenuController } from '../ui/parity/world-menu-controller';

type Opts<F extends (o: any) => unknown> = Parameters<F>[0];

/** What the checks need from play.ts beyond the HUD and the log. */
export interface PlayHooks {
  /** [s8social] the social e2e (play.ts runSocialE2e) */
  runSocial(): Promise<Record<string, unknown>>;
  /** [parity] the parity e2e's options, built from play.ts's travel, hardline and elevator helpers */
  parity(): Omit<Opts<typeof parityE2e>, 'hud' | 'log'>;
  /** the parity layer, for the checks that read it */
  parityState: Opts<typeof pdaE2e>['parity'];
  skipTutorial(): Omit<Opts<typeof skipTutorialE2e>, 'hud' | 'log'>;
  /** the social layer and the client (Compile.uia's 60 / 61 path); the social layer may not have mounted */
  social(): Opts<typeof compileE2e>['social'] | undefined;
  client(): Opts<typeof compileE2e>['client'];
  preview: Pick<Opts<typeof portraitE2e>, 'preview' | 'sample'>;
  combatUi(): Opts<typeof conditionsE2e>['combat'];
  phase: Opts<typeof pvpE2e>['phase'];
  /** [parity] 3D world right-click PopupMenu.uia controller and camera/move helpers for ?e2e=worldmenu. */
  worldMenu?(): {
    menu: WorldMenuController | undefined;
    canvas: HTMLCanvasElement;
    feet(): [number, number, number] | null;
    walkTo(x: number, z: number): Promise<[number, number, number] | null>;
    lookAt(pos: readonly number[]): void;
    tick(n?: number): Promise<unknown>;
    withdraw(): void;
  };
}

export interface PlayE2eContext { hud: Hud; log(s: string): void; play: PlayHooks }
export type PlayE2e = (c: PlayE2eContext) => Promise<Record<string, unknown>>;

const checks = import.meta.glob<{ default: PlayE2e }>('./play/*.ts');
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1, -'.ts'.length);
const byName = new Map(Object.entries(checks).map(([path, load]) => [nameOf(path), load]));

/** The check names this registry runs (sorted). */
export function playE2eNames(): string[] { return [...byName.keys()].sort(); }
export function hasPlayE2e(name: string | null): name is string { return !!name && byName.has(name); }
export async function runPlayE2e(name: string, c: PlayE2eContext): Promise<Record<string, unknown>> {
  const load = byName.get(name);
  if (!load) throw new Error('no e2e named ' + name);
  return (await load()).default(c);
}
