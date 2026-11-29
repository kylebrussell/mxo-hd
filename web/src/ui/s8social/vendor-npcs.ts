/**
 * Vendor NPCs in the world (mxo-hd PR 1184): the merchants are designer statics of the sectors' `.sidgo` files
 * (src/world/objects.ts parseDesignerStatics), GOs with a Vendor component. Their server id is the static's mxoId
 * (`sector << 20 | index`, hds `staticObjects_*.csv` mxoId), and the server opens the stock whose `vendor_items.csv`
 * row names that id (`npc_static_id`, or `vendor_static_id` for the rows that already named the merchant).
 *
 * - **Drawn** by the props layer (src/world/props.ts): their GOB `Model/DescriptionID` is a rigged .moa
 *   (`characters-NPC/Vendors/seated-*-vendor-*.moa`), idling on the first clip of `Model/AutoAnimLoopedRezListID`.
 * - **Named** from the GOB: `Info/MoreInfoID` is the nameplate string, "Alsaud\r\n<Item Vendor>" (`Info/InfoID` is
 *   the bare name). Every one of the 116 Vendor-component statics in the three districts has such a "<… Vendor>"
 *   string (tools/probe-merchants.ts), so that is the test here: no name patterns.
 * - **Used** with E (or by clicking it and E): `80 c8 <mxoId u32> 02 00` (CLIENT_OBJECTINTERACTION_STATIC with
 *   HUMAN_NPC), the record the stock client sends ("Aisaud <Item Vendor>" in native QA); the server answers with the
 *   stock (`81 0d`), which opens Vendor.uia.
 * - **Targeted** locally: a static NPC has no server view, so clicking one sets `HudState.staticTarget` (the target
 *   window shows it) instead of the server target.
 *
 * Pure except for the GOB / string lookups the caller passes; the list is rebuilt only when the statics change.
 */
type V3 = [number, number, number];

export interface StaticLike { mxoId: number; goid: number; pos: V3; yaw?: number; source?: string }
export interface VendorNpc {
  mxoId: number; goid: number;
  /** Floor position (the static record's origin; the server's CSV position is 145 higher). */
  pos: V3; yaw: number;
  /** The GOB's display strings: the bare name and the nameplate ("Alsaud <Item Vendor>", one line). */
  name: string; label: string;
}

export interface VendorLookup {
  /** GOB record of a goid: its Info/InfoID and Info/MoreInfoID string ids (src/ui/install/gob.ts). */
  record(goid: number): Promise<{ name: string; infoId?: number; moreInfoId?: number } | null>;
  str(id: number | undefined): string | undefined;
}

/** "Name\r\n<Item Vendor>" → the vendor's title, or null when the string isn't a vendor's nameplate. */
export function vendorLabel(s: string | undefined): { name: string; label: string } | null {
  if (!s) return null;
  const m = /^(.*?)\s*\r?\n\s*(<[^<>]*Vendor>)\s*$/s.exec(s);
  if (!m) return null;
  return { name: m[1].trim(), label: `${m[1].trim()} ${m[2]}` };
}

/** The vendor NPCs among statics, from their GOB records (cached per goid). */
export class VendorNpcs {
  private looks = new Map<number, Promise<{ name: string; label: string } | null>>();
  private known = new Map<number, { name: string; label: string } | null>();
  private list: VendorNpc[] = [];
  private seen = -1;
  private seenFirst: StaticLike | undefined;

  constructor(private statics: () => readonly StaticLike[], private lookup: VendorLookup) {}

  private look(goid: number) {
    let p = this.looks.get(goid);
    if (!p) {
      p = this.lookup.record(goid).then((r) => vendorLabel(this.lookup.str(r?.moreInfoId)), () => null);
      this.looks.set(goid, p);
      void p.then((v) => { this.known.set(goid, v); this.seen = -1; });
    }
    return this.known.get(goid);
  }

  /** Every vendor NPC among the loaded statics (designer statics only; one per server id). */
  all(): VendorNpc[] {
    const st = this.statics();
    if (st.length === this.seen && st[0] === this.seenFirst) return this.list;
    const out: VendorNpc[] = [];
    const ids = new Set<number>();
    let pending = false;
    for (const s of st) {
      if (s.source !== undefined && s.source !== 'designer') continue;
      const v = this.look(s.goid);
      if (v === undefined) { pending = true; continue; }
      if (!v || ids.has(s.mxoId)) continue;
      ids.add(s.mxoId);
      out.push({ mxoId: s.mxoId, goid: s.goid, pos: [s.pos[0], s.pos[1], s.pos[2]], yaw: s.yaw ?? 0, ...v });
    }
    this.list = out;
    // Looks still loading: build again next time.
    this.seen = pending ? -1 : st.length; this.seenFirst = st[0];
    return out;
  }

  /** Waits for every GOB lookup the current statics need (for checks). */
  async settled(): Promise<VendorNpc[]> {
    this.all();
    await Promise.all([...this.looks.values()]);
    this.seen = -1;
    return this.all();
  }

  /** Vendors within `radius` (XZ) and `height` of a point, nearest first. */
  near(p: readonly number[], radius = 300, height = 300): (VendorNpc & { d: number })[] {
    return this.all().map((v) => ({ ...v, d: Math.hypot(v.pos[0] - p[0], v.pos[2] - p[2]) }))
      .filter((v) => v.d <= radius && Math.abs(v.pos[1] - p[1]) <= height).sort((a, b) => a.d - b.d);
  }

  byId(mxoId: number): VendorNpc | undefined { return this.all().find((v) => v.mxoId === mxoId); }
}
