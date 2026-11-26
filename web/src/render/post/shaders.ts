/**
 * WGSL for the post-processing chain (fullscreen passes). Conventions: UV (0,0) is the top-left texel, Y down;
 * NDC Y is up. Depth is reversed-Z infinite (1 at the near plane, 0 at infinity); view z = near / depth.
 */

/** Shared uniform for every post pass (PostChain writes it once per frame). Byte size POST_BYTES. */
export const POST_WGSL = /* wgsl */ `
struct Post {
  reproj: mat4x4f,      // current unjittered clip -> previous unjittered clip
  viewToWorld: mat4x4f, // camera rotation (view -> world directions)
  renderSize: vec4f,    // w, h, 1/w, 1/h of the scene targets
  outputSize: vec4f,    // w, h, 1/w, 1/h of the output (canvas)
  jitter: vec4f,        // jitter in render px (x, y down), then in NDC (x, y up)
  proj: vec4f,          // P00, P11, near, frame index
  tone: vec4f,          // exposure (linear), tonemap (0 clamp, 1 ACES, 2 AgX, 3 neutral, 4 gamma-space passthrough), bloom, AO strength
  taa: vec4f,           // blend alpha, history valid, upscale ratio, -
  fogColor: vec4f,      // rgb, atmosphere amount (0 = off)
  fog: vec4f,           // eye y, density, height falloff, max distance
  sun: vec4f,           // direction to the sun (world), scattering strength
  ao: vec4f,            // radius (world units), bias, intensity, AO resolution divisor
  finish: vec4f,        // sharpness, dither amount, bloom threshold, bloom knee
  ldr: vec4f,           // w, h, 1/w, 1/h of the tonemapped (pre-upscale) image
  haze: vec4f,          // [lod] the environment's fog near, far (world units), max, green tint 0..1
};
@group(0) @binding(0) var<uniform> P: Post;

struct FsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vsFull(@builtin(vertex_index) i: u32) -> FsOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: FsOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
/** Every pass binds P at 0 ('auto' layouts drop unused bindings): passes that need nothing from it call this. */
fn usesP() -> f32 { return P.proj.w * 0.0; }
fn ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }
`;
export const POST_BYTES = 64 * 2 + 16 * 13;

/** MSAA depth -> single-sample depth (nearest sample) for SSAO, motion and fog. */
export const DEPTH_RESOLVE_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var msDepth: texture_depth_multisampled_2d;
@fragment fn fs(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 {
  let ip = vec2i(p.xy);
  var d = 0.0;
  for (var s = 0; s < i32(textureNumSamples(msDepth)); s++) { d = max(d, textureLoad(msDepth, ip, s)); }
  return d + usesP();
}`;

/** Camera motion for every pixel from depth: uv(current) - uv(previous). Objects that move draw over it. */
export const CAMERA_MOTION_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var depthTex: texture_depth_2d;
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let d = textureLoad(depthTex, vec2i(p.xy), 0);
  let uv = p.xy * P.renderSize.zw;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - P.jitter.zw;
  let prev = P.reproj * vec4f(ndc, d, 1.0);
  if (prev.w <= 1e-6) { return vec4f(0.0, 0.0, 0.0, 0.0); }
  let pn = prev.xy / prev.w;
  return vec4f((ndc - pn) * vec2f(0.5, -0.5), 0.0, 1.0);
}`;

/** Scalable ambient obscurance from depth only (normals reconstructed), at full or half render resolution. */
export const SSAO_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var depthTex: texture_depth_2d;
fn viewPos(ip: vec2i) -> vec3f {
  let d = max(textureLoad(depthTex, ip, 0), 1e-7);
  let z = P.proj.z / d;
  let uv = (vec2f(ip) + 0.5) * P.renderSize.zw;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - P.jitter.zw;
  return vec3f(ndc.x * z / P.proj.x, ndc.y * z / P.proj.y, z);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let maxI = vec2i(P.renderSize.xy) - 1;
  let ip = min(vec2i(p.xy * P.ao.w), maxI);
  let d = textureLoad(depthTex, ip, 0);
  if (d < 1e-6) { return vec4f(1.0); }
  let c = viewPos(ip);
  // normal from the flatter of the two neighbours on each axis (no halos across depth edges)
  let l = viewPos(max(ip - vec2i(1, 0), vec2i(0))); let r = viewPos(min(ip + vec2i(1, 0), maxI));
  let u = viewPos(max(ip - vec2i(0, 1), vec2i(0))); let b = viewPos(min(ip + vec2i(0, 1), maxI));
  let dx = select(c - l, r - c, abs(r.z - c.z) < abs(c.z - l.z));
  let dy = select(c - u, b - c, abs(b.z - c.z) < abs(c.z - u.z));
  var n = normalize(cross(dx, dy));
  if (dot(n, c) > 0.0) { n = -n; }
  let R = P.ao.x;
  let rpx = R * P.proj.y * 0.5 * P.renderSize.y / c.z;
  if (rpx < 1.0) { return vec4f(1.0); }
  let rmax = min(rpx, 160.0);
  let rot = ign(vec2f(ip) + vec2f(f32(u32(P.proj.w) % 8u) * 5.588238)) * 6.2831853;
  var occ = 0.0;
  let N = 12;
  for (var i = 0; i < N; i++) {
    let t = (f32(i) + 0.5) / f32(N);
    let a = rot + f32(i) * 2.3999632;
    let off = vec2f(cos(a), sin(a)) * (sqrt(t) * rmax);
    let sp = clamp(ip + vec2i(round(off)), vec2i(0), maxI);
    let v = viewPos(sp) - c;
    let vv = dot(v, v);
    let f = max(0.0, 1.0 - vv / (R * R));
    occ += f * max(0.0, dot(v, n) * inverseSqrt(vv + 1e-3) - P.ao.y);
  }
  let ao = max(0.0, 1.0 - P.ao.z * occ / f32(N));
  return vec4f(ao, 0.0, 0.0, 1.0);
}`;

/** Depth-aware separable blur of the AO (direction in the entry point). */
export const AO_BLUR_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var aoTex: texture_2d<f32>;
fn blur(p: vec2f, dir: vec2i) -> f32 {
  let size = vec2i(textureDimensions(aoTex));
  let ip = vec2i(p);
  let maxR = vec2i(P.renderSize.xy) - 1;
  let z0 = P.proj.z / max(textureLoad(depthTex, min(vec2i(vec2f(ip) * P.ao.w), maxR), 0), 1e-7);
  var s = 0.0; var w = 0.0;
  for (var i = -3; i <= 3; i++) {
    let q = clamp(ip + dir * i, vec2i(0), size - 1);
    let z = P.proj.z / max(textureLoad(depthTex, min(vec2i(vec2f(q) * P.ao.w), maxR), 0), 1e-7);
    let wi = exp(-f32(i * i) * 0.18) * exp(-abs(z - z0) / (z0 * 0.04 + 1.0));
    s += textureLoad(aoTex, q, 0).r * wi; w += wi;
  }
  return s / w;
}
@fragment fn fsH(@builtin(position) p: vec4f) -> @location(0) vec4f { return vec4f(blur(p.xy, vec2i(1, 0)), 0.0, 0.0, 1.0); }
@fragment fn fsV(@builtin(position) p: vec4f) -> @location(0) vec4f { return vec4f(blur(p.xy, vec2i(0, 1)), 0.0, 0.0, 1.0); }`;

/**
 * Temporal anti-aliasing with upscaling (TAAU): runs at output resolution. The current frame is reconstructed from
 * the 3x3 render texels around this pixel, weighted by the distance of each jittered sample to the pixel centre
 * (in output pixels); history is reprojected with the motion of the nearest surface in that 3x3 (dilation),
 * sampled with Catmull-Rom, and clipped to the variance box of the neighbourhood in YCoCg. Blending happens in a
 * luminance-compressed space so bright pixels do not flicker.
 */
export const TAA_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var colorTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var motionTex: texture_2d<f32>;
@group(0) @binding(4) var historyTex: texture_2d<f32>;
@group(0) @binding(5) var linSamp: sampler;
fn tm(c: vec3f) -> vec3f { return c / (1.0 + luma(c)); }
fn itm(c: vec3f) -> vec3f { return c / max(1e-4, 1.0 - luma(c)); }
fn toY(c: vec3f) -> vec3f { return vec3f(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b); }
fn fromY(c: vec3f) -> vec3f { return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }
fn clipBox(q: vec3f, mn: vec3f, mx: vec3f) -> vec3f {
  let ce = 0.5 * (mx + mn); let e = 0.5 * (mx - mn) + vec3f(1e-5);
  let v = q - ce; let a = abs(v / e);
  let m = max(a.x, max(a.y, a.z));
  return select(q, ce + v / m, m > 1.0);
}
fn hist(uv: vec2f) -> vec3f {
  let size = P.outputSize.xy;
  let sp = uv * size;
  let t1 = floor(sp - 0.5) + 0.5;
  let f = sp - t1;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let t0 = (t1 - 1.0) * P.outputSize.zw; let t3 = (t1 + 2.0) * P.outputSize.zw;
  let t12 = (t1 + w2 / w12) * P.outputSize.zw;
  var r = textureSampleLevel(historyTex, linSamp, vec2f(t12.x, t0.y), 0.0).rgb * (w12.x * w0.y);
  r += textureSampleLevel(historyTex, linSamp, vec2f(t0.x, t12.y), 0.0).rgb * (w0.x * w12.y);
  r += textureSampleLevel(historyTex, linSamp, t12, 0.0).rgb * (w12.x * w12.y);
  r += textureSampleLevel(historyTex, linSamp, vec2f(t3.x, t12.y), 0.0).rgb * (w3.x * w12.y);
  r += textureSampleLevel(historyTex, linSamp, vec2f(t12.x, t3.y), 0.0).rgb * (w12.x * w3.y);
  let wsum = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max(r / wsum, vec3f(0.0));
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy * P.outputSize.zw;
  let rs = P.renderSize.xy;
  let rp = uv * rs;
  let sp = rp + P.jitter.xy;
  let base = vec2i(floor(sp));
  let toOut = P.outputSize.xy * P.renderSize.zw;
  let maxI = vec2i(rs) - 1;
  var sum = vec3f(0.0); var wsum = 0.0; var wmax = 0.0;
  var m1 = vec3f(0.0); var m2 = vec3f(0.0);
  var bestD = -1.0; var bestP = base;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let t = clamp(base + vec2i(x, y), vec2i(0), maxI);
      let c = tm(max(textureLoad(colorTex, t, 0).rgb, vec3f(0.0)));
      let d = ((vec2f(t) + 0.5 - P.jitter.xy) - rp) * toOut;
      let w = exp(-2.0 * dot(d, d));
      sum += c * w; wsum += w; wmax = max(wmax, w);
      let yc = toY(c); m1 += yc; m2 += yc * yc;
      let z = textureLoad(depthTex, t, 0);
      if (z > bestD) { bestD = z; bestP = t; }
    }
  }
  let cur = sum / max(wsum, 1e-6);
  let mv = textureLoad(motionTex, bestP, 0).xy;
  let prevUv = uv - mv;
  var res = cur;
  let offscreen = any(prevUv < vec2f(0.0)) || any(prevUv > vec2f(1.0));
  if (P.taa.y > 0.5 && !offscreen) {
    let mean = m1 / 9.0;
    let sigma = sqrt(max(m2 / 9.0 - mean * mean, vec3f(0.0)));
    // Looser box when upscaling (the neighbourhood is coarser than the output) and when still.
    let speed = length(mv * P.outputSize.xy);
    let g = mix(1.25, 0.9, clamp(speed / 8.0, 0.0, 1.0)) * mix(1.0, 1.25, clamp(P.taa.z - 1.0, 0.0, 1.0));
    let h = fromY(clipBox(toY(tm(hist(prevUv))), mean - g * sigma, mean + g * sigma));
    let a = clamp(P.taa.x * max(wmax, 0.15) + clamp(speed / 64.0, 0.0, 1.0) * 0.1, 0.0, 1.0);
    res = mix(h, cur, a);
  }
  return vec4f(itm(res), 1.0);
}`;

/** Bloom (Jimenez 2014): 13-tap downsample chain (Karis average + soft threshold on the first), tent upsample. */
export const BLOOM_WGSL = POST_WGSL + /* wgsl */ `
struct Level { srcTexel: vec4f, params: vec4f };   // params.x = first level, y = upsample radius
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var linSamp: sampler;
@group(0) @binding(3) var<uniform> L: Level;
fn s(uv: vec2f) -> vec3f { return textureSampleLevel(src, linSamp, uv, 0.0).rgb; }
fn karis(c: vec3f) -> f32 { return 1.0 / (1.0 + luma(c)); }
fn thresh(c: vec3f) -> vec3f {
  let br = max(c.r, max(c.g, c.b));
  let t = P.finish.z; let k = max(1e-4, t * P.finish.w);
  var soft = clamp(br - t + k, 0.0, 2.0 * k);
  soft = soft * soft / (4.0 * k);
  return c * max(soft, br - t) / max(br, 1e-4);
}
@fragment fn fsDown(i: FsOut) -> @location(0) vec4f {
  let t = L.srcTexel.xy; let uv = i.uv;
  let a = s(uv + t * vec2f(-2.0, -2.0)); let b = s(uv + t * vec2f(0.0, -2.0)); let c = s(uv + t * vec2f(2.0, -2.0));
  let d = s(uv + t * vec2f(-1.0, -1.0)); let e = s(uv + t * vec2f(1.0, -1.0));
  let f = s(uv + t * vec2f(-2.0, 0.0)); let g = s(uv); let h = s(uv + t * vec2f(2.0, 0.0));
  let j = s(uv + t * vec2f(-1.0, 1.0)); let k = s(uv + t * vec2f(1.0, 1.0));
  let l = s(uv + t * vec2f(-2.0, 2.0)); let m = s(uv + t * vec2f(0.0, 2.0)); let n = s(uv + t * vec2f(2.0, 2.0));
  if (L.params.x > 0.5) {
    let g0 = (d + e + j + k) * 0.25; let g1 = (a + b + f + g) * 0.25; let g2 = (b + c + g + h) * 0.25;
    let g3 = (f + g + l + m) * 0.25; let g4 = (g + h + m + n) * 0.25;
    let w0 = karis(g0) * 0.5; let w1 = karis(g1) * 0.125; let w2 = karis(g2) * 0.125; let w3 = karis(g3) * 0.125; let w4 = karis(g4) * 0.125;
    let r = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
    return vec4f(thresh(r), 1.0);
  }
  let r = (d + e + j + k) * 0.125 + (a + c + l + n) * 0.03125 + (b + f + h + m) * 0.0625 + g * 0.125;
  return vec4f(r, 1.0);
}
@fragment fn fsUp(i: FsOut) -> @location(0) vec4f {
  let t = L.srcTexel.xy * L.params.y; let uv = i.uv;
  var r = s(uv) * 4.0;
  r += (s(uv + vec2f(-t.x, 0.0)) + s(uv + vec2f(t.x, 0.0)) + s(uv + vec2f(0.0, -t.y)) + s(uv + vec2f(0.0, t.y))) * 2.0;
  r += s(uv + vec2f(-t.x, -t.y)) + s(uv + vec2f(t.x, -t.y)) + s(uv + vec2f(-t.x, t.y)) + s(uv + vec2f(t.x, t.y));
  return vec4f(r / 16.0, 1.0 + usesP());
}`;

/** HDR -> display: AO, atmosphere, bloom, exposure, tonemap, sRGB encode. Output is sRGB-encoded rgba8unorm. */
export const TONEMAP_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var aoTex: texture_2d<f32>;
@group(0) @binding(4) var depthTex: texture_depth_2d;
@group(0) @binding(5) var linSamp: sampler;
@group(0) @binding(6) var motionTex: texture_2d<f32>;
fn srgb(c: vec3f) -> vec3f {
  let lo = c * 12.92; let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3f(0.0031308));
}
fn aces(x: vec3f) -> vec3f {
  // Stephen Hill's fit of the ACES RRT+ODT (sRGB primaries in, display-linear out).
  let i = mat3x3f(vec3f(0.59719, 0.07600, 0.02840), vec3f(0.35458, 0.90834, 0.13383), vec3f(0.04823, 0.01566, 0.83777));
  let o = mat3x3f(vec3f(1.60475, -0.10208, -0.00327), vec3f(-0.53108, 1.10813, -0.07276), vec3f(-0.07367, -0.00605, 1.07602));
  let v = i * x;
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(o * (a / b), vec3f(0.0), vec3f(1.0));
}
fn agx(c: vec3f) -> vec3f {
  // AgX base (Troy Sobotka), polynomial fit of the default contrast curve by Benjamin Wrensch.
  let m = mat3x3f(vec3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
                  vec3f(0.0784335999999992, 0.878468636469772, 0.0784336),
                  vec3f(0.0792237451477643, 0.0791661274605434, 0.879142973793104));
  let mi = mat3x3f(vec3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
                   vec3f(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
                   vec3f(-0.0990297440797205, -0.0989611768448433, 1.15107367264116));
  var x = clamp((log2(max(m * c, vec3f(1e-10))) + 12.47393) / 16.5, vec3f(0.0), vec3f(1.0));
  let x2 = x * x; let x4 = x2 * x2;
  x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  return clamp(pow(max(mi * x, vec3f(0.0)), vec3f(2.2)), vec3f(0.0), vec3f(1.0));
}
fn neutral(c0: vec3f) -> vec3f {
  // Khronos PBR Neutral's highlight roll-off, without its toe offset: identity below 0.76, so the original's
  // colours and darks stay exactly as authored and only HDR highlights (sun, lamps, bloom) are compressed.
  var c = c0;
  let peak = max(c.r, max(c.g, c.b));
  if (peak < 0.76) { return c; }
  let np = 1.0 - 0.0576 / (peak + 0.24 - 0.76);
  c *= np / peak;
  let g = 1.0 - 1.0 / (0.15 * (peak - np) + 1.0);
  return mix(c, vec3f(np), g);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let ip = vec2i(p.xy);
  let uv = p.xy * P.ldr.zw;
  var c = max(textureLoad(hdrTex, ip, 0).rgb, vec3f(0.0));
  let d = textureLoad(depthTex, min(vec2i(uv * P.renderSize.xy), vec2i(P.renderSize.xy) - 1), 0);
  if (P.tone.w > 0.0) {
    let ao = textureSampleLevel(aoTex, linSamp, uv, 0.0).r;
    c *= mix(1.0, ao, P.tone.w);
  }
  if (P.fogColor.w > 0.0) {
    // [lod] atmospheric haze (docs/PERF.md, draw-distance step 4). The world's materials leave out the original's
    // linear fog while this is on (it ended hard at the fog distance); here, per pixel:
    //   distance haze   transmittance exp(-(d / far)^1.6 * 2.6): the original's amount at mid range, no hard end;
    //   height fog      exponential in height, integrated along the ray (eye at P.fog.x, falloff P.fog.z);
    //   in-scattering   the haze colour, brighter towards the sun (a simple phase term);
    //   sky             a haze band at the horizon, so far silhouettes melt into the sky without a seam.
    // The haze colour is the environment's fog colour, tinted green by P.haze.w.
    let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    let sky = d <= 1e-7;
    let z = select(P.proj.z / d, 1.0, sky);
    let v = vec3f(ndc.x * z / P.proj.x, ndc.y * z / P.proj.y, z);
    let w = (P.viewToWorld * vec4f(v, 0.0)).xyz;
    let dir = w / max(length(w), 1e-3);
    let tint = mix(vec3f(1.0), vec3f(0.86, 1.14, 0.9), P.haze.w);
    let mu = max(dot(dir, P.sun.xyz), 0.0);
    let inscatter = P.fogColor.rgb * tint * (1.0 + (pow(mu, 6.0) * 0.8 + pow(mu, 48.0) * 1.5) * P.sun.w);
    var f = 0.0;
    if (sky) {
      // the horizon band: thick at the horizon, gone a few degrees up
      f = exp(-max(dir.y, 0.0) * 14.0) * 0.85 * P.haze.z;
    } else {
      let dist = length(w);
      let far = max(P.haze.y, 1000.0);
      let tau = pow(dist / far, 1.6) * 2.6 * P.haze.z;
      let k = P.fog.z;
      let hd = min(dist, P.fog.w);
      let dy = dir.y * hd * k;
      let line = select((1.0 - exp(-dy)) / dy, 1.0, abs(dy) < 1e-3);
      let height = P.fog.y * hd * exp(-k * P.fog.x) * line;
      f = 1.0 - exp(-(tau + height));
    }
    c = mix(c, inscatter, clamp(f, 0.0, 1.0) * P.fogColor.w);
  }
  c += textureSampleLevel(bloomTex, linSamp, uv, 0.0).rgb * P.tone.z;
  c *= P.tone.x;
  let dbg = u32(P.taa.w + 0.5);
  if (dbg == 1u) { return vec4f(vec3f(textureSampleLevel(aoTex, linSamp, uv, 0.0).r), 1.0); }
  if (dbg == 2u) {
    let m = textureLoad(motionTex, min(vec2i(uv * P.renderSize.xy), vec2i(P.renderSize.xy) - 1), 0).xy * P.renderSize.xy;
    return vec4f(clamp(vec3f(0.5 + m.x * 0.05, 0.5 + m.y * 0.05, 0.5), vec3f(0.0), vec3f(1.0)), 1.0);
  }
  if (dbg == 3u) { return vec4f(vec3f(pow(d, 0.25)), 1.0); }
  let mode = u32(P.tone.y + 0.5);
  // mode 4: the scene is already in the original's gamma space (Classic): no curve, no encode
  if (mode == 4u) { return vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), 1.0); }
  if (mode == 1u) { c = aces(c); } else if (mode == 2u) { c = agx(c); } else if (mode == 3u) { c = neutral(c); }
  return vec4f(srgb(clamp(c, vec3f(0.0), vec3f(1.0))), 1.0);
}`;

/** FXAA 3.11 (quality, 12 search steps) on the sRGB-encoded image. */
export const FXAA_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var linSamp: sampler;
fn L(uv: vec2f) -> f32 { return dot(textureSampleLevel(src, linSamp, uv, 0.0).rgb, vec3f(0.299, 0.587, 0.114)); }
var<private> Q: array<f32, 12> = array<f32, 12>(1.0, 1.0, 1.0, 1.0, 1.0, 1.5, 2.0, 2.0, 2.0, 2.0, 4.0, 8.0);
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let inv = 1.0 / vec2f(textureDimensions(src));
  let uv = p.xy * inv;
  let center = textureSampleLevel(src, linSamp, uv, 0.0);
  let m = dot(center.rgb, vec3f(0.299, 0.587, 0.114));
  let n = L(uv + vec2f(0.0, -inv.y)); let s = L(uv + vec2f(0.0, inv.y));
  let e = L(uv + vec2f(inv.x, 0.0)); let w = L(uv + vec2f(-inv.x, 0.0));
  let mx = max(m, max(max(n, s), max(e, w))); let mn = min(m, min(min(n, s), min(e, w)));
  let range = mx - mn;
  if (range < max(0.0312, mx * 0.125)) { return center + usesP(); }
  let nw = L(uv + vec2f(-inv.x, -inv.y)); let ne = L(uv + vec2f(inv.x, -inv.y));
  let sw = L(uv + vec2f(-inv.x, inv.y)); let se = L(uv + vec2f(inv.x, inv.y));
  let edgeH = abs(-2.0 * w + nw + sw) + 2.0 * abs(-2.0 * m + n + s) + abs(-2.0 * e + ne + se);
  let edgeV = abs(-2.0 * n + nw + ne) + 2.0 * abs(-2.0 * m + w + e) + abs(-2.0 * s + sw + se);
  let horz = edgeH >= edgeV;
  let l1 = select(w, n, horz); let l2 = select(e, s, horz);
  let g1 = l1 - m; let g2 = l2 - m;
  let steep1 = abs(g1) >= abs(g2);
  let gs = 0.25 * max(abs(g1), abs(g2));
  var stepLen = select(inv.x, inv.y, horz);
  var avg = 0.5 * (l2 + m);
  if (steep1) { stepLen = -stepLen; avg = 0.5 * (l1 + m); }
  var cuv = uv;
  if (horz) { cuv.y += stepLen * 0.5; } else { cuv.x += stepLen * 0.5; }
  let off = select(vec2f(0.0, inv.y), vec2f(inv.x, 0.0), horz);
  var uv1 = cuv - off; var uv2 = cuv + off;
  var e1 = L(uv1) - avg; var e2 = L(uv2) - avg;
  var r1 = abs(e1) >= gs; var r2 = abs(e2) >= gs;
  if (!r1) { uv1 -= off; } if (!r2) { uv2 += off; }
  for (var i = 2; i < 12; i++) {
    if (r1 && r2) { break; }
    if (!r1) { e1 = L(uv1) - avg; r1 = abs(e1) >= gs; }
    if (!r2) { e2 = L(uv2) - avg; r2 = abs(e2) >= gs; }
    if (!r1) { uv1 -= off * Q[i]; }
    if (!r2) { uv2 += off * Q[i]; }
  }
  let d1 = select(uv.y - uv1.y, uv.x - uv1.x, horz);
  let d2 = select(uv2.y - uv.y, uv2.x - uv.x, horz);
  let dir1 = d1 < d2;
  let dmin = min(d1, d2);
  let thick = d1 + d2;
  let pixOff = -dmin / thick + 0.5;
  let smaller = m < avg;
  let ok = (select(e2, e1, dir1) < 0.0) != smaller;
  var fo = select(0.0, pixOff, ok);
  let la = (1.0 / 12.0) * (2.0 * (n + s + e + w) + nw + ne + sw + se);
  let s1 = clamp(abs(la - m) / range, 0.0, 1.0);
  let s2 = (-2.0 * s1 + 3.0) * s1 * s1;
  fo = max(fo, s2 * s2 * 0.75);
  var fuv = uv;
  if (horz) { fuv.y += fo * stepLen; } else { fuv.x += fo * stepLen; }
  return vec4f(textureSampleLevel(src, linSamp, fuv, 0.0).rgb, 1.0);
}`;

/** Resample the tonemapped image to the output size: Catmull-Rom up, box-filtered down. */
export const UPSCALE_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var linSamp: sampler;
fn S(uv: vec2f) -> vec3f { return textureSampleLevel(src, linSamp, uv, 0.0).rgb; }
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy * P.outputSize.zw;
  let size = vec2f(textureDimensions(src));
  let inv = 1.0 / size;
  if (size.x > P.outputSize.x * 1.01) {
    let o = 0.25 * (size * P.outputSize.zw) * inv;
    let r = S(uv + vec2f(-o.x, -o.y)) + S(uv + vec2f(o.x, -o.y)) + S(uv + vec2f(-o.x, o.y)) + S(uv + vec2f(o.x, o.y));
    return vec4f(r * 0.25, 1.0);
  }
  let sp = uv * size;
  let t1 = floor(sp - 0.5) + 0.5;
  let f = sp - t1;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let t0 = (t1 - 1.0) * inv; let t3 = (t1 + 2.0) * inv; let t12 = (t1 + w2 / w12) * inv;
  var r = S(vec2f(t12.x, t0.y)) * (w12.x * w0.y) + S(vec2f(t0.x, t12.y)) * (w0.x * w12.y) + S(t12) * (w12.x * w12.y)
        + S(vec2f(t3.x, t12.y)) * (w3.x * w12.y) + S(vec2f(t12.x, t3.y)) * (w12.x * w3.y);
  let ws = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return vec4f(clamp(r / ws, vec3f(0.0), vec3f(1.0)), 1.0);
}`;

/** To the canvas: contrast-adaptive sharpening (AMD CAS, no scaling) and a 1-LSB triangular dither. */
export const FINAL_WGSL = POST_WGSL + /* wgsl */ `
@group(0) @binding(1) var src: texture_2d<f32>;
fn T(ip: vec2i) -> vec3f { return textureLoad(src, clamp(ip, vec2i(0), vec2i(textureDimensions(src)) - 1), 0).rgb; }
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let ip = vec2i(p.xy);
  var c = T(ip);
  let sharp = P.finish.x;
  if (sharp > 0.0) {
    let a = T(ip + vec2i(-1, -1)); let b = T(ip + vec2i(0, -1)); let cc = T(ip + vec2i(1, -1));
    let d = T(ip + vec2i(-1, 0)); let f = T(ip + vec2i(1, 0));
    let g = T(ip + vec2i(-1, 1)); let h = T(ip + vec2i(0, 1)); let i = T(ip + vec2i(1, 1));
    var mn = min(min(min(d, c), min(f, b)), h);
    mn += min(mn, min(min(a, cc), min(g, i)));
    var mx = max(max(max(d, c), max(f, b)), h);
    mx += max(mx, max(max(a, cc), max(g, i)));
    let amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, vec3f(1e-4)), vec3f(0.0), vec3f(1.0)));
    let wgt = amp * (-1.0 / mix(8.0, 5.0, sharp));
    c = clamp((b * wgt + d * wgt + f * wgt + h * wgt + c) / (1.0 + 4.0 * wgt), vec3f(0.0), vec3f(1.0));
  }
  if (P.finish.y > 0.0) {
    let fr = f32(u32(P.proj.w) % 64u);
    let n = ign(p.xy + fr * 7.31) + ign(p.xy * 1.37 + 3.1 + fr * 3.71) - 1.0;
    c += vec3f(n * P.finish.y / 255.0);
  }
  return vec4f(c, 1.0);
}`;
