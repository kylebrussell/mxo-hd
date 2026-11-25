# MxO client asset formats (7.6005 client)

How the static world is stored, as decoded for this spike. Everything here was worked out from the user's own
install with read-only tools. The parsers in `src/formats/` are the executable version of this page, and
`tests/synth.ts` builds synthetic files from the same layouts. All values are little-endian.

## Coverage

These numbers come from `npm run probe -- "" <world>`, which runs every parser over a whole district.

| District | Sectors | Prefab placements | Prop placements | Unique .eprf / .prop | Material tokens resolved | Textures decoded | Failures |
|---|---|---|---|---|---|---|---|
| Tutorial | 36 | 1,404 | 108 + nested | 14 / 17 | 17,208 / 17,208 | 102 / 102 | 0 |
| Slums + Barrens | 1,493 | 35,621 | 152,061 + nested | 434 / 483 | 369,401 / 369,401 | 1,059 / 1,060 | 1 texture rid is missing from the install |
| Downtown | 792 | all | all | 438 / 475 | all | 1,185 / 1,186 | same missing rid |
| International | 391 | all | all | 205 / 380 | all | 738 / 739 | same missing rid |

The full Slums world is 16.9 M triangles at the highest level of detail (LOD 0).

## Archive: `rezmap.ltb` + `packmaps/*.pkb`

The `.pkb` files are plain concatenations with no compression and no headers. `rezmap.ltb` is the index.

```
0x00 u32 version 0x00050019
0x14 u32 N   bytes of string-offset table
0x18 u32 S   bytes of string blob
0x1c u32 R   bytes of records (count * 56)
0x20 N/4 x u32 offsets into the blob, then the blob (NUL-terminated names)
     1024 x {u32 byte offset into records, u32 count}       hash buckets, bucket = rid & 0x3ff
     R bytes of 56-byte records:
       u32 rid, u32 flags, 9 x u32 string index (1-based, 0-terminated), u32 type, u32 offset, u32 size
       flags 4 = packed: string[0] is the .pkb name under packmaps/
       flags 1 = loose: the string indices are path components (resource/music/x.wav)
```

The install has 119,359 records, and the parse takes about 0.1 s in the browser. `rezmap.lta` is an older text
listing with paths. It's useful for names but stale: some of its pack ordinals are wrong. The client does not need it.

**Gotcha:** `resource/materials/environment_materials.mla` (rid `0x04000000` in the .lta) has **no** .ltb record. Its
bytes are in `interface_interlock_materials.pkb`, immediately after `alt_materials.mla` (rid `0x22000077`), as an
MLIB of about 1.3 MB. `AssetStore.readMaterialLibraries()` reads it from there. Without it, 1.3% of Slums material
tokens don't resolve.

## Chunk files (`.prop`, `.eprf`, `.mla`, `.ilb`, `.slod`, `.cod` …)

```
file header 0x20: tag, u32 size, u32, u32, u32 0xdabeef02, zero padding   (roots at 0x20)
  older files: 0x80-byte header, 0xcc fill or leftover tool memory, root tag repeated at 0x80
chunk: char[4] tag, u32 size (payload bytes), u32 word
  word & 0x80000000  leaf: (word >> 24) & 0x7f = format flags (0x03 = zlib mesh)
  otherwise          node: word = child count, payload = children
```

## Textures: `.txa`

The header is 0x26 bytes, followed by the mip chain from largest to smallest with no padding.

```
0x00 u16 18, u16 1    0x14 u32 file size - 0x18    0x18 u32 usage flags
0x1c u32 format       0x20 u16 width   0x22 u16 height   0x24 u16 mip count
```

A census of every `.txa` in the install gave these format codes, and every file's size matches the formula:

| Code | Meaning | Files |
|---|---|---|
| 12 | DXT1 | 7,040 |
| 14 | DXT5 | 6,073 |
| 1 | A8R8G8B8, stored as bytes B,G,R,A | 2,250 |
| 13 | DXT3 | 1,028 |
| 15 | 16 bits per pixel; bump maps only | 22 |

To tell 13 from 14 apart, I looked at the alpha blocks: 13 has explicit 4-bit alpha (mostly `ff×8`), and 14 has
interpolated alpha. In WebGPU, DXT1/3/5 upload directly as `bc1/bc2/bc3-rgba-unorm`. Without BC support, they are
decoded in WASM.

## Static meshes: `.prop` (SIMP) and `.eprf` (EPRF)

Both use vertex format `0x13`: 32 bytes per vertex, made of `f32 pos[3], f32 normal[3], f32 uv[2]`, followed by `u16`
triangle-list indices. Coordinates are LithTech's: left-handed, Y up, 1 unit ≈ 1 cm.

- **`.prop`**
  - Structure: `SIMP{ DIMS(bbox) TEXT(u32 n, n x texture rid) MESH{ SMSH… } }`.
  - SMSH header (40 bytes): 12 zero bytes, `-1,-1,-1`, then `u16 texture slot` and 6 bytes of `0xff`, then `u32 raw size`
    and `u32 packed size`.
  - The header is followed by zlib data that holds `u32 size, u32 nv, u32 nt, u32 fmt`, the vertices and the indices.
- **`.eprf`** (exterior prefab: building shells, streets, sidewalks, bridges)
  - Structure: `PLOD{ PLOD{ DATA(f32 LOD distance) 01300000{ MESH… } } … }`, plus `PDTL SHDM SHDV WTRV GRAS PPRT
    PRJR TBBT BOXH OCCL EPPL`.
  - A MESH is uncompressed: `u8 slot, u8 slot, u16, u32 size, i32 -1, u32 size-4, u32 nv, u32 nt, u32 ?`, then the
    vertices, the indices and a 64-byte trailer.
  - A mesh whose first u16 is `0x7fff` is a placeholder and has no geometry.
  - Validated on 7,176 meshes from 600 random prefabs.
  - `EPPL` starts with `u16` material slot count.
  - An eprf names **no textures**. Each mesh's `slot` indexes the placement's material tokens (next section).
- **`.iprf`** (interior prefab: floors, rooms) is a different container: an offset table of embedded chunk files with
  `IRBH` and `LITE` chunks. It is not decoded yet; interiors are the next step.

## Materials: `.mla` (MLIB)

```
MLIB{ MATS{ MATE{ INFO(u32 category, char[4] name)
                  BLOK{ RSDB('REND' u32 renderstyle rid, u32 n, n x (char[4] key, u32 value), u32 0)
                        SPRP('SURF' u32, 'TYPE' u32, u8) } } … } }
```

The RSDB keys are `SPEC`, `BASE` (the diffuse texture rid) and `BUMP`. Material names are 4-character tokens such as
`~05x`, `~1i3` or `DEFE`. The environment and alt libraries together hold 9,115 materials.

## World index: `.metr` (loose file per world)

The file contains `SINS{count}`, then one `SCIN` per sector:

- `u16 len + path` (backslashes), then `u16 sector index` and `i16 grid[6]`
- `f32 min[3], max[3], size[3]`
- `u32 rid` of each of the sector's files: SSR, SID, SIDI, SIDG, NAV, COD
- a property schema (DSHD) and values (ISHD); the server already reads these

The sector origin used for placement is `(min.x, 0, min.z)`.

## Sector statics: `.sid` / `.sidi` (OSID)

The file starts with `'OSID' u32 0x115 u32 u32` and `u32 @0x0c` = offset of the first buffer, followed by a DSHD
schema. After that come 10 buffers, chained as `(u32 length, u32 offset = here + 8)`.

Buffer 1 holds the exterior prefab instances (EPI): `u32 count`, then records. I validated the record layout below
by walking all 400 random `.sid` files byte-exactly.

```
u32 eprf rid
i16 pivot[3], boxMin[3], boxMax[3]       (x10 = world units, sector-local)
u16 rotation (quarter turns about Y), u16 0, u32 ?, u16 instance id
char[4] material token[16]              (per eprf material slot; 0 = unused)
u32 m, m x 8 bytes
u32 n, n x 74-byte game-object static   (u32 goid, u32 static id, f32 pos[3], f32 quat[4], …)
u32 c, u32 ?, c x prop record           (positions in prefab-local space)
u32 d, d x 12 bytes
ISHD property block (16-byte header incl. size), u32 0
```

Buffer 6 holds the exterior prop instances: `u32 count, u32 ?`, then prop records. Each record is
`u32 prop rid, f32 pos[3], f32 quat[4] (x,y,z,w), f32 bboxMin[3], bboxMax[3], char[4] token[4], u32 kind, u32 n`,
followed by `n x 72-byte` baked triangles (3 x {pos, rgba, uv}, probably decals or shadows; not used).

Buffer 3 holds the game-object statics that the server CSVs already use. In `.sidi`, buffer 0 holds the interior prefab
instances (`mxo-hd/research/world-data/navmesh.py` finds them by shape); they are not decoded here.

Placement works the same way the client does it (client.dll 0x6246b0c0/0x62111670, per
`mxo-hd/research/world-data/native_prefab_transform.py`):

- **Prefab vertex:** `world = quarterTurn(local, rot) + pivot + sectorOrigin`, where quarterTurn maps
  `(x,z) → 0:(x,z) 1:(z,-x) 2:(-x,-z) 3:(-z,x)`.
- **Prop:** `world = parent · (quat, pos) · local`. The parent is the sector origin for buffer-6 props, and the
  prefab transform for props nested in an EPI.
- **Prop textures:** taken from the prop's `TEXT` list. The record tokens name materials whose BASE is the same texture.

## Characters: `.ska`, `.mga`, `.moa`, `.ana`, `.tbl`, `library.rsia` (Stage 3)

Decoded in Stage 3; the byte layouts, coverage numbers and how they fit together (skinning, retargeting, RSI
assembly) are in [STAGE3.md](STAGE3.md#formats). Every file of each type in the install parses to the byte:
318 `.ska`, 2,989 `.mga`, 4,281 `.moa`, 8,400 `.ana`, 22 `.tbl`, and `library.rsia` (1,314 component records).

## Not decoded in this spike (evidence)

| Format | What it is | Notes |
|---|---|---|
| `.rsa` | Render styles (D3D9 fixed-function state) | Version 5. Lists BASE/… stages with blend factors. It is needed for correct culling, transparency and env maps. |
| `.ilb` (ILDB chunk file) | Interlock combat choreography | 1,524 files. `GRP`/`NAME`/`DATA` chunks name sequences such as "DP vs KP:Finishing Moves". |
| `.uia` | UI layouts | 228 files. Read together with the Python 2.3 UI scripts in `resource/Python/*.ltp`. |
| `.iprf` | Interior prefabs | Container of chunk files, see above. |
| `.nav`, `.ssr`, `.slod`, `.cod` | Nav mesh, space grid, sector LOD mesh, CODF classes | Partly decoded in mxo-hd/mxo-research. `.slod` holds one RMSH per sector and would make a good far-LOD. |
