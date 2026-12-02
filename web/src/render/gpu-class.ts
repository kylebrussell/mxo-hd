/**
 * First-run graphics preset from the hardware (docs/PERF.md "Hardware-aware defaults"). Everyone used to start on
 * `high`, which an integrated GPU can't hold at a laptop's native resolution. On the first run (no saved settings) the
 * client looks at the WebGPU adapter and times a short GPU probe, predicts each preset's GPU frame time at the canvas's
 * output size, and starts on the best preset that fits the budget. Never above `high` (so capable hardware looks as
 * it did) or below `low` (the cheapest for a fill-bound GPU: classic draws MSAA 4x at native resolution), and the
 * choice is saved like a player's: once there are saved settings this never runs again.
 *
 * The prediction is calibrated on one machine (an RTX 3080 Ti, the docs/PERF.md rig): each preset's GPU ms there
 * standing at Mara, as fixed + per-megapixel terms (PRESET_COST), and the probe's score there (PROBE_REF). Another GPU's
 * cost is that times PROBE_REF / its score: the probe is the same kind of work (full-screen rgba16float passes) that
 * dominates the frame at high resolution.
 */
import { PRESETS, type PresetName } from './settings';

export interface AdapterFacts {
  vendor: string;
  architecture: string;
  description: string;
  /** A software adapter (SwiftShader, WARP): `adapter.info.isFallbackAdapter` or the older `adapter.isFallbackAdapter`. */
  fallback: boolean;
}

export type GpuClass = 'fallback' | 'integrated' | 'discrete' | 'unknown';

export function adapterFacts(adapter: GPUAdapter): AdapterFacts {
  const info = ((adapter as unknown as { info?: GPUAdapterInfo }).info ?? {}) as Partial<GPUAdapterInfo> & { isFallbackAdapter?: boolean };
  const old = (adapter as unknown as { isFallbackAdapter?: boolean }).isFallbackAdapter;
  return {
    vendor: (info.vendor ?? '').toLowerCase(), architecture: (info.architecture ?? '').toLowerCase(),
    description: info.description ?? '', fallback: !!(info.isFallbackAdapter ?? old),
  };
}

/** Intel's discrete GPUs (Arc); every other Intel GPU is integrated. */
const INTEL_DISCRETE = /xe-hpg|alchemist|battlemage|xe2-hpg|gen-12hp|dg2/;
/** Integrated parts that Chrome names in the description when it gives one. */
const INTEGRATED_DESC = /\b(uhd|iris|hd graphics|radeon\(tm\) graphics|radeon graphics|vega \d+|radeon \d{3}m|adreno|mali|powervr|apple m\d)/i;

/** What kind of GPU this adapter is, from what WebGPU tells (vendor and architecture; the description is often empty). */
export function classifyAdapter(f: AdapterFacts): GpuClass {
  if (f.fallback || /swiftshader|warp|llvmpipe|basic render/i.test(f.description) || f.vendor === 'google') return 'fallback';
  if (INTEGRATED_DESC.test(f.description)) return 'integrated';
  if (f.vendor === 'intel') return INTEL_DISCRETE.test(f.architecture) || /\barc\b/i.test(f.description) ? 'discrete' : 'integrated';
  // Apple silicon, phones and tablets: unified memory, a shared GPU (the probe tells an M-Max from an M1)
  if (/^(apple|qualcomm|arm|imagination|img-tec|samsung|broadcom|mesa)$/.test(f.vendor)) return 'integrated';
  if (f.vendor === 'nvidia') return 'discrete';
  return 'unknown'; // AMD: an APU and a Radeon card both say "amd" / "rdna-n"
}

/**
 * GPU cost of each preset on the calibration rig (an RTX 3080 Ti, standing at Mara, docs/PERF.md "Frame round 1"):
 * `perMP` is the slope between 7.1 and 33.2 MP of output, where every pass is fill-bound (the part that grows with
 * resolution and scales with a slower GPU's fill rate); `fixed` is the shadow cascades (resolution-independent).
 * Below ~7 MP the RTX's own per-pass overheads dominate, and those don't carry over to another GPU, so they're left
 * out. `maxPixels` is the preset's resolution cap.
 */
export const PRESET_COST: Record<'low' | 'medium' | 'high', { fixed: number; perMP: number; maxPixels: number }> = {
  low: { fixed: 0.05, perMP: 0.07, maxPixels: PRESETS.low.maxPixels },
  medium: { fixed: 0.12, perMP: 0.18, maxPixels: PRESETS.medium.maxPixels },
  high: { fixed: 0.25, perMP: 0.23, maxPixels: PRESETS.high.maxPixels },
};
/** The probe's score on the calibration rig (megapixel-passes per GPU ms; 60.9–61.5 in three runs). */
export const PROBE_REF = 61;
/** Share of the frame budget a first-run preset may use standing at Mara (busier scenes cost more; dynamic resolution
 * covers the rest down to its floor). */
export const BUDGET_SHARE = 0.5;

/** Predicted GPU ms of a preset at this output size on a GPU with this probe score. */
export function predictMs(preset: keyof typeof PRESET_COST, outputPixels: number, score: number): number {
  const c = PRESET_COST[preset];
  const px = c.maxPixels > 0 ? Math.min(outputPixels, c.maxPixels) : outputPixels;
  return (c.fixed + c.perMP * (px / 1e6)) * (PROBE_REF / Math.max(1e-3, score));
}

export interface PresetChoice { preset: PresetName; class: GpuClass; reason: string; predictedMs?: Partial<Record<'low' | 'medium' | 'high', number>> }

/**
 * The first-run preset. `score` is the probe's (null when it couldn't run: no timestamps and no timing, or it failed);
 * `outputPixels` the canvas's device-pixel count; `targetFps` the frame-rate target (60).
 */
export function choosePreset(f: AdapterFacts, score: number | null, outputPixels: number, targetFps = 60): PresetChoice {
  const cls = classifyAdapter(f);
  // low, not classic: classic draws MSAA 4x at native resolution, which a fill-bound device pays for (SwiftShader:
  // classic 214 ms, low 70 ms a frame at 640x360, docs/PERF.md)
  if (cls === 'fallback') return { preset: 'low', class: cls, reason: 'software adapter' };
  if (score == null || !(score > 0)) {
    return cls === 'integrated' ? { preset: 'medium', class: cls, reason: 'integrated GPU, no probe' } : { preset: 'high', class: cls, reason: 'no probe' };
  }
  const budget = (1000 / targetFps) * BUDGET_SHARE;
  const predictedMs: PresetChoice['predictedMs'] = {};
  for (const p of ['high', 'medium', 'low'] as const) predictedMs[p] = +predictMs(p, outputPixels, score).toFixed(2);
  for (const p of ['high', 'medium', 'low'] as const) {
    if (predictedMs[p]! <= budget) return { preset: p, class: cls, reason: `probe ${score}: ${p} predicted ${predictedMs[p]} ms of ${budget.toFixed(1)}`, predictedMs };
  }
  return { preset: 'low', class: cls, reason: `probe ${score}: even low predicted ${predictedMs.low} ms of ${budget.toFixed(1)}`, predictedMs };
}

// ---------------------------------------------------------------- the probe
const PROBE_W = 1920, PROBE_H = 1080, PROBE_PASSES = 16;
const PROBE_WGSL = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let d = vec2f(textureDimensions(src));
  let uv = p.xy / d;
  let o = 1.5 / d;
  // a blur-like gather (bandwidth) and a little arithmetic, like the post chain's passes
  var c = textureSampleLevel(src, smp, uv + vec2f(o.x, o.y), 0.0) + textureSampleLevel(src, smp, uv - vec2f(o.x, o.y), 0.0)
        + textureSampleLevel(src, smp, uv + vec2f(-o.x, o.y), 0.0) + textureSampleLevel(src, smp, uv + vec2f(o.x, -o.y), 0.0);
  c = c * 0.25;
  let l = dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(mix(c.rgb, vec3f(l), 0.1) + 0.001 * sin(uv.xyx * 40.0), 1.0);
}`;

/** score: megapixel-passes per GPU ms; ms: the best run's GPU time; wallMs: the whole probe, compile included. */
export interface ProbeResult { score: number; ms: number; timing: 'timestamp' | 'wall'; wallMs: number }

/**
 * Times PROBE_PASSES full-screen passes at 1920x1080 (rgba16float, four filtered taps each): the best of five runs
 * after a warm-up. GPU timestamps when the device has them, else the wall time to onSubmittedWorkDone (less exact,
 * still the right order of magnitude at this size). About 10–100 ms in all; null if anything fails.
 */
export async function probeGpu(device: GPUDevice): Promise<ProbeResult | null> {
  const made: { destroy(): void }[] = [];
  const t0 = performance.now();
  try {
    const d = device;
    const mod = d.createShaderModule({ code: PROBE_WGSL });
    const pipe = await d.createRenderPipelineAsync({
      layout: 'auto', vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] }, primitive: { topology: 'triangle-list' },
    });
    const tex = [0, 1].map(() => {
      const t = d.createTexture({ size: [PROBE_W, PROBE_H], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      made.push(t); return t;
    });
    const smp = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const groups = tex.map((t) => d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: t.createView() }, { binding: 1, resource: smp }] }));
    const ts = d.features.has('timestamp-query');
    const qs = ts ? d.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const res = ts ? d.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
    const read = ts ? d.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) : null;
    if (qs) made.push(qs); if (res) made.push(res); if (read) made.push(read);
    const run = async (): Promise<number> => {
      const enc = d.createCommandEncoder();
      for (let i = 0; i < PROBE_PASSES; i++) {
        const tw = qs && (i === 0 || i === PROBE_PASSES - 1)
          ? { querySet: qs, ...(i === 0 ? { beginningOfPassWriteIndex: 0 } : {}), ...(i === PROBE_PASSES - 1 ? { endOfPassWriteIndex: 1 } : {}) } : undefined;
        const p = enc.beginRenderPass({ colorAttachments: [{ view: tex[(i + 1) & 1].createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.1, 0.2, 0.3, 1] }], ...(tw ? { timestampWrites: tw } : {}) });
        p.setPipeline(pipe); p.setBindGroup(0, groups[i & 1]); p.draw(3); p.end();
      }
      if (qs && res && read) { enc.resolveQuerySet(qs, 0, 2, res, 0); enc.copyBufferToBuffer(res, 0, read, 0, 16); }
      const t0 = performance.now();
      d.queue.submit([enc.finish()]);
      await d.queue.onSubmittedWorkDone();
      const wall = performance.now() - t0;
      if (!read) return wall;
      await read.mapAsync(GPUMapMode.READ);
      const t = new BigInt64Array(read.getMappedRange().slice(0));
      read.unmap();
      const ms = Number(t[1] - t[0]) / 1e6;
      return ms > 0 && ms < 10000 ? ms : wall;
    };
    await run(); // warm-up (pipeline, clocks)
    let best = Infinity;
    for (let i = 0; i < 5; i++) best = Math.min(best, await run());
    if (!(best > 0) || !isFinite(best)) return null;
    return { score: +((PROBE_W * PROBE_H * PROBE_PASSES) / 1e6 / best).toPrecision(3), ms: +best.toPrecision(3), timing: ts ? 'timestamp' : 'wall', wallMs: Math.round(performance.now() - t0) };
  } catch {
    return null;
  } finally {
    for (const x of made) x.destroy();
  }
}

/**
 * First run (nothing saved yet): probe the GPU, choose the preset and switch to it (which saves it, so the next load
 * keeps it and the player's own choice wins from then on). Returns what it measured and chose.
 */
export async function applyHardwarePreset(
  store: { usePreset(p: PresetName): void }, device: GPUDevice, facts: AdapterFacts, outputPixels: number, apply = true, forceProbe = false,
): Promise<PresetChoice & { probe: ProbeResult | null }> {
  const probe = classifyAdapter(facts) === 'fallback' && !forceProbe ? null : await probeGpu(device);
  const choice = choosePreset(facts, probe?.score ?? null, outputPixels);
  if (apply) store.usePreset(choice.preset);
  return { ...choice, probe };
}

// ---------------------------------------------------------------- GPU LRU cache budgets (docs/PERF.md frame round 21)

const MiB = 2 ** 20;

export type WorldCacheTier = 'fallback' | 'low-memory' | 'integrated-4g' | 'integrated' | 'unknown' | 'discrete' | 'fixed';

export interface WorldCacheBudgets {
  /** Max GPU buffer bytes parked in the unloaded exterior LRU (0 = disabled). */
  extBytes: number;
  /** Max GPU buffer bytes parked in the unloaded per-placement interior LRU (0 = disabled). */
  intBytes: number;
  /** Hardware/override tier selected. */
  tier: WorldCacheTier;
  gpuClass: GpuClass;
  deviceMemoryGB: number | null;
}

/** Named GPU LRU cache caps (bytes) by hardware tier; discrete matches rounds 18 + 20 (48 + 64 = 112 MiB). */
export const WORLD_CACHE_TIERS: Record<WorldCacheTier, { extBytes: number; intBytes: number }> = {
  fallback: { extBytes: 0, intBytes: 0 },
  'low-memory': { extBytes: 0, intBytes: 0 },
  'integrated-4g': { extBytes: 12 * MiB, intBytes: 16 * MiB },
  integrated: { extBytes: 24 * MiB, intBytes: 32 * MiB },
  unknown: { extBytes: 32 * MiB, intBytes: 40 * MiB },
  discrete: { extBytes: 48 * MiB, intBytes: 64 * MiB },
  fixed: { extBytes: 48 * MiB, intBytes: 64 * MiB },
};

/** Safe read of Chrome's `navigator.deviceMemory` (GiB, 0.25..8) when exposed, else null. */
export function readDeviceMemoryGB(): number | null {
  if (typeof navigator === 'undefined') return null;
  const dm = (navigator as unknown as { deviceMemory?: unknown }).deviceMemory;
  return typeof dm === 'number' && Number.isFinite(dm) && dm > 0 ? dm : null;
}

/**
 * docs/PERF.md frame round 21: size the exterior and per-placement interior GPU LRU caps to the device's GPU class
 * (`classifyAdapter`), system RAM (`navigator.deviceMemory`), and active quality preset (`textureBudgetMB`).
 * Keeps full 48 + 64 MiB on 8+ GiB discrete GPUs, halves to 24 + 32 MiB on 8+ GiB integrated GPUs (shared RAM),
 * steps down to 12 + 16 MiB on 4 GiB integrated GPUs, and disables parking on <= 2 GiB or software adapters.
 */
export function worldCacheBudgets(
  adapter: AdapterFacts | undefined,
  deviceMemoryGB: number | null | undefined,
  qualityName?: string,
  overrideTier?: WorldCacheTier | null,
): WorldCacheBudgets {
  const gpuClass: GpuClass = adapter ? classifyAdapter(adapter) : 'unknown';
  const dm = typeof deviceMemoryGB === 'number' && Number.isFinite(deviceMemoryGB) && deviceMemoryGB > 0 ? deviceMemoryGB : null;

  if (overrideTier && overrideTier in WORLD_CACHE_TIERS) {
    const cap = WORLD_CACHE_TIERS[overrideTier];
    return { extBytes: cap.extBytes, intBytes: cap.intBytes, tier: overrideTier, gpuClass, deviceMemoryGB: dm };
  }

  let tier: WorldCacheTier;
  let extBytes: number;
  let intBytes: number;

  if (gpuClass === 'fallback') {
    tier = 'fallback'; extBytes = 0; intBytes = 0;
  } else if (dm !== null && dm <= 2) {
    tier = 'low-memory'; extBytes = 0; intBytes = 0;
  } else if (gpuClass === 'integrated') {
    if (dm !== null && dm <= 4) {
      tier = 'integrated-4g'; extBytes = 12 * MiB; intBytes = 16 * MiB;
    } else {
      tier = 'integrated'; extBytes = 24 * MiB; intBytes = 32 * MiB;
    }
  } else if (gpuClass === 'discrete') {
    if (dm !== null && dm <= 4) {
      tier = 'integrated'; extBytes = 24 * MiB; intBytes = 32 * MiB;
    } else {
      tier = 'discrete'; extBytes = 48 * MiB; intBytes = 64 * MiB;
    }
  } else {
    // unknown (e.g. AMD where WebGPU hides APU vs dGPU, or minimal test harness)
    if (dm !== null && dm <= 4) {
      tier = 'integrated-4g'; extBytes = 16 * MiB; intBytes = 24 * MiB;
    } else {
      tier = 'unknown'; extBytes = 32 * MiB; intBytes = 40 * MiB;
    }
  }

  // Clamp proportionally for lower quality presets so low/medium don't park high-preset amounts of memory.
  if (qualityName === 'low') {
    extBytes = Math.min(extBytes, 16 * MiB);
    intBytes = 0;
  } else if (qualityName === 'medium') {
    extBytes = Math.min(extBytes, 32 * MiB);
    intBytes = Math.min(intBytes, 40 * MiB);
  }

  return { extBytes, intBytes, tier, gpuClass, deviceMemoryGB: dm };
}
