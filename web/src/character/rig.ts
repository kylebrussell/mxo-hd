import { Skeleton } from '../formats/ska';
import { Mat4, Quat, Vec3, fromRotTrans, identity, invertAffine, mul, quatFromMat } from './math';

/** Scratch for Rig.globals (single-threaded: each call finishes with it). */
const LOCAL = new Float32Array(16);

/**
 * A flat bone list for one character: the body skeleton, then any attached child skeletons (hands, heads) and
 * pseudo-bones. Every bone keeps its bind pose as a local (parent-space) rotation + translation, and the
 * inverse bind matrix that maps its mesh vertices into bone space.
 *
 *   global(bone) = global(parent) * local(bone)        column vectors
 *   skin(bone)   = global(bone) * inverseBind(bone)     the palette entry the vertex shader uses
 */
export interface RigBone {
  name: string;
  parent: number;
  inverseBind: Mat4;
  bindT: Vec3;
  bindQ: Quat;
  /** Skeleton the bone came from (rid), for matching animations authored on it. */
  skeleton: number;
  /** Retarget translation offsets keyed by the skeleton an animation was authored on (see ska.ts). */
  retarget: Map<number, Vec3>;
}

export class Rig {
  readonly bones: RigBone[] = [];
  private byName = new Map<string, number>();
  /** Bones of the body skeleton (the ones body animations drive): indices [0, bodyCount). */
  bodyCount = 0;

  find(name: string): number { return this.byName.get(name.toLowerCase()) ?? -1; }

  private push(b: RigBone): number {
    const i = this.bones.length;
    this.bones.push(b);
    if (!this.byName.has(b.name.toLowerCase())) this.byName.set(b.name.toLowerCase(), i);
    return i;
  }

  /**
   * Append a skeleton. For the body pass no parent. A child skeleton (moa child node) hangs off `parentBone` with the
   * node's attachment offset; its root's local transform becomes offset * rootBind.
   */
  addSkeleton(sk: Skeleton, rid: number, parentBone = -1, offsetT: Vec3 = [0, 0, 0], offsetQ: Quat = [0, 0, 0, 1]): number {
    const base = this.bones.length;
    const offset = fromRotTrans(offsetQ, offsetT);
    sk.bones.forEach((b, i) => {
      let local: Mat4;
      if (b.parent >= 0) local = mul(invertAffine(sk.bones[b.parent].bindGlobal), b.bindGlobal);
      else local = parentBone >= 0 ? mul(offset, b.bindGlobal) : new Float32Array(b.bindGlobal);
      const retarget = new Map<number, Vec3>();
      for (const r of b.retarget) retarget.set(r.skeleton, [r.offset[12], r.offset[13], r.offset[14]]);
      this.push({
        name: b.name,
        parent: b.parent >= 0 ? base + b.parent : parentBone,
        inverseBind: new Float32Array(b.inverseBind),
        bindT: [local[12], local[13], local[14]],
        bindQ: quatFromMat(local),
        skeleton: rid,
        retarget,
      });
    });
    if (parentBone < 0 && base === 0) this.bodyCount = this.bones.length;
    return base;
  }

  /**
   * A bone that carries meshes authored in another bone's local space (for example a hand mesh in hand-skeleton
   * space when the hand skeleton itself is not loaded): identity inverse bind, identity local transform.
   */
  addPseudoBone(name: string, parentBone: number): number {
    return this.push({ name, parent: parentBone, inverseBind: identity(), bindT: [0, 0, 0], bindQ: [0, 0, 0, 1], skeleton: 0, retarget: new Map() });
  }

  /** Bind-pose local transforms (3 / 4 floats per bone). */
  bindPose(): { t: Float32Array; q: Float32Array } {
    const n = this.bones.length;
    const t = new Float32Array(n * 3), q = new Float32Array(n * 4);
    this.bones.forEach((b, i) => { t.set(b.bindT, i * 3); q.set(b.bindQ, i * 4); });
    return { t, q };
  }

  /** Globals (16 floats per bone) from local transforms. Parents always precede children. */
  globals(t: Float32Array, q: Float32Array, out = new Float32Array(this.bones.length * 16)): Float32Array {
    // docs/PERF.md "HUD round 3": offsets into q and t and one scratch matrix, no views or arrays per bone per frame
    const local = LOCAL;
    for (let i = 0; i < this.bones.length; i++) {
      fromRotTrans(q, t, local, 0, i * 4, i * 3);
      const p = this.bones[i].parent;
      if (p < 0) out.set(local, i * 16);
      else mul(out, local, out, i * 16, p * 16, 0);
    }
    return out;
  }

  /** Skinning palette: global * inverseBind per bone. */
  palette(globals: Float32Array, out = new Float32Array(this.bones.length * 16)): Float32Array {
    for (let i = 0; i < this.bones.length; i++) mul(globals, this.bones[i].inverseBind, out, i * 16, i * 16, 0);
    return out;
  }
}
