/**
 * Read-only: walks a straight line over the real nav mesh with NavWorld.move, as the client does, and prints where it
 * ends, how often walls stopped it and the floor it stood on. Writes nothing.
 *   npx vite-node tools/probe-walk.ts [MxO folder] [world] x0 z0 y0 x1 z1 [x2 z2 ...]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { NavWorld, parseNav } from '../src/world/nav';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL!;
const world = process.argv[3] ?? 'slums';
const a = process.argv.slice(4).map(Number);
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const nav = new NavWorld();
let pos: [number, number, number] = [a[0], a[2], a[1]];
for (const s of sectors) {
  const near = (x: number, z: number) => x > s.min[0] - 3000 && x < s.max[0] + 3000 && z > s.min[2] - 3000 && z < s.max[2] + 3000;
  if (near(pos[0], pos[2]) || a.slice(3).some((_, i, r) => i % 2 === 0 && near(r[i], r[i + 1]))) nav.add(s, parseNav(await store.read(s.nav)));
}
console.log(`${nav.sectors.length} sectors; start`, pos, nav.locate(...pos) ? 'on mesh' : 'OFF mesh');
for (let i = 3; i + 1 < a.length; i += 2) {
  const [tx, tz] = [a[i], a[i + 1]];
  let walls = 0, steps = 0, airborne = 0;
  while (Math.hypot(tx - pos[0], tz - pos[2]) > 1 && steps < 4000) {
    const d = Math.hypot(tx - pos[0], tz - pos[2]), v = Math.min(d, 450 * 0.025);
    const r = nav.move(pos, [pos[0] + ((tx - pos[0]) / d) * v, pos[1], pos[2] + ((tz - pos[2]) / d) * v], 0.025);
    if (r.blocked) walls++;
    if (!r.grounded) airborne++;
    if (r.blocked && Math.hypot(r.pos[0] - pos[0], r.pos[2] - pos[2]) < 0.01) { pos = r.pos; break; }
    pos = r.pos; steps++;
  }
  const h = nav.locate(...pos);
  console.log(`to ${tx},${tz}: at ${pos.map((v) => v.toFixed(1)).join(', ')} after ${steps} steps, ${walls} blocked, ${airborne} airborne;`,
    h ? `region ${h.region} polygon ${h.polygon} floor ${h.floorY.toFixed(1)}` : 'no polygon');
}
