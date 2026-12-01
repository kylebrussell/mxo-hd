/**
 * docs/RENDER-WORKER.md: the messages between the page (WorkerBackend) and the render worker (render-worker.ts).
 * Everything here is structured-cloneable; the canvas is transferred once in `init`.
 */
import type { RenderSettings } from './settings';
import type { InstallSource } from '../workers/protocol';
import type { SectorInfo } from '../formats/metr';
import type { Quality } from '../world/quality';
import type { WorldStats } from '../world/world';
import type { ChainStats } from './post/chain';
import type { AdapterFacts } from './gpu-class';
import type { AvatarBatch, AvatarReply, AvatarReport } from '../game/avatars-remote';
import type { ObjectOp, ObjectsReport } from '../world/objects-remote';
import type { FxOp, FxReport } from './fx-remote';

/**
 * What starts a frame in the render worker: its own requestAnimationFrame, drawing the newest camera the page sent
 * ('raf'), or each frame message from the page ('message', one in flight: steps 2–4).
 */
export type FramePace = 'raf' | 'message';

export interface CameraState { pos: [number, number, number]; yaw: number; pitch: number }

/** What the page asks of a world opened in the worker. */
export interface WorldOpen {
  metr: string;
  env?: string;
  quality?: string | Partial<Quality>;
  infos?: SectorInfo[];
  useBundles?: boolean;
  useRing?: boolean;
  occlusion?: boolean;
}

export type ToWorker =
  /** `pace`: what drives the worker's frames (docs/RENDER-WORKER.md "Frame pacing"); 'raf' unless asked otherwise. */
  | { type: 'init'; canvas: OffscreenCanvas; settings: RenderSettings; bc: boolean; size: [number, number]; slow?: number; pace?: FramePace; latch?: number }
  | { type: 'install'; source: InstallSource; workers?: number; derived?: string; urgentBelow?: number }
  | { type: 'settings'; settings: RenderSettings }
  | { type: 'size'; size: [number, number] }
  | { type: 'openWorld'; id: number; world: WorldOpen }
  | { type: 'worldFlags'; id: number; useBundles?: boolean; useRing?: boolean; occlusion?: boolean }
  | { type: 'setQuality'; id: number; quality: string | Partial<Quality> }
  | { type: 'ready'; id: number; rid: number; pos: [number, number, number]; timeoutMs: number; radius: number }
  | { type: 'hold'; above: number }
  | { type: 'disposeWorld'; id: number }
  /** `plates`: [id, x, y, z] per nameplate anchor to depth-test after this frame (step 3c). */
  | { type: 'frame'; seq: number; cam: CameraState; sentAt: number; plates?: number[] }
  | { type: 'idle'; rid: number }
  // step 3a: the avatars (src/game/avatars-remote.ts)
  | { type: 'avatarsInit' }
  | ({ type: 'avatars' } & AvatarBatch)
  | { type: 'avatarsSettled'; rid: number }
  // step 3b: doors, booths and props (src/world/objects-remote.ts)
  | { type: 'objectsInit' }
  | { type: 'objects'; ops: ObjectOp[] }
  // step 3c: combat FX (src/render/fx-remote.ts)
  | { type: 'fxInit' }
  | { type: 'fx'; ops: FxOp[] };

/** The last frame, as the page's perf numbers and HUD readout want it. */
export interface FrameReport {
  seq: number;
  /** Worker CPU ms of the frame: world update + render. */
  cpuMs: number;
  renderCpuMs: number;
  updateMs: number;
  lastGpuMs: number | null;
  parts: Record<string, number>;
  passes: Record<string, number> | null;
  chain: ChainStats;
  sampleCount: number;
  drawCalls: number;
  triangles: number;
  /** performance.timeOrigin-relative ms in the worker when the frame was submitted; and the page's send time. */
  submittedAt: number;
  sentAt: number;
  /** The frame drew a camera not drawn before (with 'raf' pacing the worker also draws the last one again). */
  fresh: boolean;
  /** 'raf' pacing: frames drawn, vblanks where the late latch waited, and waits that got the fresh camera (cumulative). */
  latch?: { frames: number; waited: number; caught: number };
  world?: { id: number; stats: WorldStats; readyTrace: unknown; night: boolean };
  avatars?: AvatarReport;
  objects?: ObjectsReport;
  fx?: FxReport;
  /** Step 3c: the nameplates the last occlusion answer hid (sent when a new answer came). */
  plates?: { occluded: number[]; last: { tested: number; occluded: number; at: number; ms: number } };
}

export type FromWorker =
  | { type: 'ready'; supportsBC: boolean; adapter: AdapterFacts; pace: FramePace; latch: number }
  | { type: 'installed' }
  | { type: 'worldOpened'; id: number }
  | { type: 'worldFailed'; id: number; error: string }
  | { type: 'readyDone'; rid: number; ok: boolean; readyTrace: unknown }
  | { type: 'frame'; report: FrameReport }
  | { type: 'idleDone'; rid: number }
  | { type: 'reply'; rid: number }
  | AvatarReply
  | { type: 'log'; text: string }
  | { type: 'error'; error: string; fatal: boolean };
