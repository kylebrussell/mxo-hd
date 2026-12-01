using System;
using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Exterior world geometry read at run time from the user's own client install (MXO_INSTALL, the folder holding
    /// rezmap.ltb), for an eye-height line-of-sight test. Nothing derived from it is written to disk or committed.
    ///
    /// <para>Formats as decoded for the web client (web/docs/FORMATS.md, web/src/formats/*.ts): rezmap.ltb indexes
    /// packmaps/*.pkb; a world's loose .metr lists its sectors (box and .sid rid); a .sid's buffer 1 places exterior
    /// prefabs (.eprf: building shells, walls, streets, bridges) with a quarter turn and a pivot; an .eprf's first PLOD
    /// holds its most detailed meshes (vertex format 0x13, u16 triangle lists).</para>
    ///
    /// <para>Props (.prop: lamps, fences, cars, rubble) placed by .sid buffer 6 and nested in prefab placements are loaded
    /// with their quaternion pose. Interiors: each sector's .sidi buffer 0 places interior prefabs (.iprf: floors, rooms,
    /// lobbies) with the same quarter turn and pivot; every room's RMSH/GSRF meshes (web/src/formats/iprf.ts) go into one
    /// triangle hierarchy per .iprf, in its own frame, shared by all its placements, and the eye line is transformed into
    /// that frame. Props placed inside interiors are not loaded. The retail test,
    /// <c>physics.clearLine</c>, runs against the client's collision world, which we have not decoded (the .eprf
    /// TBBT/BOXH chunks); render triangles stand in for it. See docs/COMBAT-DEPTH.md.</para>
    ///
    /// <para>Sectors load on a worker the first time a sight test needs them; until then the test answers
    /// "unknown" and the caller keeps the floor-path check, so no game thread waits on the disk.</para>
    /// </summary>
    public static class ClientGeometry
    {
        public const string InstallVariable = "MXO_INSTALL";
        /// <summary>Loaded sectors kept in memory; the least recently used beyond this are dropped.</summary>
        public const int SectorCacheLimit = 512;

        private static readonly Dictionary<ushort, string> Worlds = new Dictionary<ushort, string>
        {
            [0] = "resource/worlds/final_world/tutorial_v2/tutorial_v2.metr",
            [1] = "resource/worlds/final_world/slums_barrens_full.metr",
            [2] = "resource/worlds/final_world/downtown/dt_world.metr",
            [3] = "resource/worlds/final_world/international/it.metr",
        };

        private static readonly object initLock = new object();
        private static bool initialised;
        private static Source source;
        private static readonly ConcurrentDictionary<ushort, SectorInfo[]> districts = new ConcurrentDictionary<ushort, SectorInfo[]>();
        private static readonly ConcurrentDictionary<long, SectorMesh> sectors = new ConcurrentDictionary<long, SectorMesh>();
        private static readonly ConcurrentDictionary<long, byte> loading = new ConcurrentDictionary<long, byte>();
        private static readonly ConcurrentDictionary<uint, float[]> prefabs = new ConcurrentDictionary<uint, float[]>();
        private static readonly ConcurrentDictionary<uint, float[]> props = new ConcurrentDictionary<uint, float[]>();
        // One hierarchy per .iprf, held strongly only by the loaded sectors that place it, so memory follows the sector
        // cache (all 1,232 unique interiors of the four cities are 3.65 M triangles).
        private static readonly ConcurrentDictionary<uint, WeakReference<SectorMesh>> interiorPrefabs =
            new ConcurrentDictionary<uint, WeakReference<SectorMesh>>();
        private static long useClock, interiorPrefabsRead, interiorTrianglesRead;

        internal sealed class SectorInfo
        {
            public int Index;
            public float MinX, MinY, MinZ, MaxX, MaxY, MaxZ;
            public uint Sid, Sidi;
        }

        /// <summary>A placed interior prefab: its shared hierarchy, the world-to-prefab transform and its world bounds.</summary>
        internal sealed class InteriorPlacement
        {
            public uint Rid;
            public SectorMesh Mesh;
            public double[] Inverse;
            public double MinX, MinY, MinZ, MaxX, MaxY, MaxZ;
            public bool Contains(double x, double y, double z) =>
                x >= MinX && x <= MaxX && y >= MinY && y <= MaxY && z >= MinZ && z <= MaxZ;
        }

        /// <summary>Where resource bytes come from: the install (rezmap + packs), or a test's dictionary.</summary>
        internal abstract class Source
        {
            public abstract byte[] Read(uint rid);
            public abstract byte[] ReadLoose(string relativePath);
            public virtual string WorldPath(ushort district) => Worlds.TryGetValue(district, out string path) ? path : null;
        }

        private sealed class InstallSource : Source
        {
            private readonly string root;
            private readonly Dictionary<uint, RezRecord> records;
            public InstallSource(string root, Dictionary<uint, RezRecord> records) { this.root = root; this.records = records; }

            public override byte[] Read(uint rid)
            {
                if (!records.TryGetValue(rid, out RezRecord r)) return null;
                string path = r.Pack != null ? Path.Combine(root, "packmaps", r.Pack) : r.Path != null ? Path.Combine(root, r.Path) : null;
                if (path == null || !File.Exists(path)) return null;
                using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                long offset = r.Pack != null ? r.Offset : 0;
                if (offset + r.Size > stream.Length) return null;
                stream.Seek(offset, SeekOrigin.Begin);
                var bytes = new byte[r.Size];
                int read = 0;
                while (read < bytes.Length)
                {
                    int n = stream.Read(bytes, read, bytes.Length - read);
                    if (n <= 0) return null;
                    read += n;
                }
                return bytes;
            }

            public override byte[] ReadLoose(string relativePath)
            {
                string path = Path.Combine(root, relativePath);
                return File.Exists(path) ? File.ReadAllBytes(path) : null;
            }
        }

        internal struct RezRecord
        {
            public uint Flags;
            public string Pack, Path;
            public uint Offset, Size;
        }

        /// <summary>Whether the install was found. Reads MXO_INSTALL once.</summary>
        public static bool Available
        {
            get
            {
                EnsureInitialised();
                return source != null;
            }
        }

        private static void EnsureInitialised()
        {
            if (Volatile.Read(ref initialised)) return;
            lock (initLock)
            {
                if (initialised) return;
                try
                {
                    string root = Environment.GetEnvironmentVariable(InstallVariable);
                    string rezmap = string.IsNullOrWhiteSpace(root) ? null : Path.Combine(root, "rezmap.ltb");
                    if (rezmap != null && File.Exists(rezmap))
                    {
                        source = new InstallSource(root, ParseRezMap(File.ReadAllBytes(rezmap)));
                        Output.WriteLine("[SIGHT] Eye-height sight uses exterior and interior geometry from the client install");
                    }
                }
                catch (Exception ex)
                {
                    source = null;
                    Output.WriteLine("[SIGHT] Client install unreadable, floor-path sight only: " + ex.Message);
                }
                Volatile.Write(ref initialised, true);
            }
        }

        /// <summary>Tests: use these resources instead of an install (null turns geometry off).</summary>
        internal static void UseSource(Source testSource)
        {
            lock (initLock)
            {
                source = testSource;
                districts.Clear();
                sectors.Clear();
                loading.Clear();
                prefabs.Clear();
                props.Clear();
                interiorPrefabs.Clear();
                Interlocked.Exchange(ref interiorPrefabsRead, 0);
                Interlocked.Exchange(ref interiorTrianglesRead, 0);
                Volatile.Write(ref initialised, true);
            }
        }

        /// <summary>Tests: forget any source so the next use reads MXO_INSTALL again.</summary>
        internal static void ResetForInstall()
        {
            lock (initLock)
            {
                source = null;
                districts.Clear();
                sectors.Clear();
                loading.Clear();
                prefabs.Clear();
                props.Clear();
                interiorPrefabs.Clear();
                Interlocked.Exchange(ref interiorPrefabsRead, 0);
                Interlocked.Exchange(ref interiorTrianglesRead, 0);
                Volatile.Write(ref initialised, false);
            }
        }

        /// <summary>Interior prefabs (.iprf) read and built since the source was set (tests and the load log).</summary>
        internal static long InteriorPrefabsRead => Interlocked.Read(ref interiorPrefabsRead);

        // ---------------------------------------------------------------- query

        /// <summary>
        /// Whether a straight line from (x,y,z) to (tx,ty,tz) misses every exterior prefab triangle, or null when that
        /// isn't known yet (no install, an unmapped world, or a sector still loading). Points are world positions.
        /// </summary>
        public static bool? Clear(ushort district, double x, double y, double z, double tx, double ty, double tz, bool wait = false)
        {
            EnsureInitialised();
            Source src = source;
            if (src == null) return null;
            SectorInfo[] infos = Sectors(src, district);
            if (infos == null) return null;
            double minX = Math.Min(x, tx), maxX = Math.Max(x, tx), minZ = Math.Min(z, tz), maxZ = Math.Max(z, tz);
            bool complete = true, clear = true;
            foreach (SectorInfo info in infos)
            {
                if (info.MaxX < minX || info.MinX > maxX || info.MaxZ < minZ || info.MinZ > maxZ) continue;
                if (!SegmentTouchesBox(x, z, tx, tz, info)) continue;
                SectorMesh mesh = Sector(src, district, info, wait);
                if (mesh == null) { complete = false; continue; }
                if (mesh.Failed) return null;
                if (clear && mesh.Hits(x, y, z, tx, ty, tz)) clear = false;
                if (clear && HitsInterior(mesh, x, y, z, tx, ty, tz)) clear = false;
            }
            if (!clear) return false;
            return complete ? true : (bool?)null;
        }

        private static bool HitsInterior(SectorMesh sector, double x, double y, double z, double tx, double ty, double tz)
        {
            foreach (InteriorPlacement p in sector.Interiors)
            {
                if (p.Mesh == null || !SegmentTouchesBox3(x, y, z, tx, ty, tz, p)) continue;
                double[] m = p.Inverse;
                double lx = m[0] * x + m[1] * y + m[2] * z + m[3], ly = m[4] * x + m[5] * y + m[6] * z + m[7], lz = m[8] * x + m[9] * y + m[10] * z + m[11];
                double ltx = m[0] * tx + m[1] * ty + m[2] * tz + m[3], lty = m[4] * tx + m[5] * ty + m[6] * tz + m[7], ltz = m[8] * tx + m[9] * ty + m[10] * tz + m[11];
                if (p.Mesh.Hits(lx, ly, lz, ltx, lty, ltz)) return true;
            }
            return false;
        }

        private static bool SegmentTouchesBox3(double x, double y, double z, double tx, double ty, double tz, InteriorPlacement b)
        {
            double t0 = 0, t1 = 1, dx = tx - x, dy = ty - y, dz = tz - z;
            return Clip(-dx, x - b.MinX, ref t0, ref t1) && Clip(dx, b.MaxX - x, ref t0, ref t1) &&
                   Clip(-dy, y - b.MinY, ref t0, ref t1) && Clip(dy, b.MaxY - y, ref t0, ref t1) &&
                   Clip(-dz, z - b.MinZ, ref t0, ref t1) && Clip(dz, b.MaxZ - z, ref t0, ref t1);
        }

        /// <summary>
        /// Whether a point lies inside a loaded interior placement whose prefab geometry was read (its bounds, 50 units of
        /// slack). Only already loaded sectors are consulted; nothing is read here.
        /// </summary>
        public static bool InteriorLoaded(ushort district, double x, double y, double z)
        {
            Source src = source;
            if (src == null || !districts.TryGetValue(district, out SectorInfo[] infos) || infos == null) return false;
            foreach (SectorInfo info in infos)
            {
                if (x < info.MinX || x > info.MaxX || z < info.MinZ || z > info.MaxZ) continue;
                if (!sectors.TryGetValue(((long)district << 32) | (uint)info.Index, out SectorMesh mesh) || mesh.Failed) continue;
                foreach (InteriorPlacement p in mesh.Interiors)
                    if (p.Mesh != null && x >= p.MinX - 50 && x <= p.MaxX + 50 && y >= p.MinY - 50 && y <= p.MaxY + 50 &&
                        z >= p.MinZ - 50 && z <= p.MaxZ + 50) return true;
            }
            return false;
        }

        private static bool SegmentTouchesBox(double x, double z, double tx, double tz, SectorInfo b)
        {
            // Liang-Barsky on the XZ rectangle.
            double t0 = 0, t1 = 1, dx = tx - x, dz = tz - z;
            return Clip(-dx, x - b.MinX, ref t0, ref t1) && Clip(dx, b.MaxX - x, ref t0, ref t1) &&
                   Clip(-dz, z - b.MinZ, ref t0, ref t1) && Clip(dz, b.MaxZ - z, ref t0, ref t1);
        }

        private static bool Clip(double p, double q, ref double t0, ref double t1)
        {
            if (Math.Abs(p) < 1e-12) return q >= 0;
            double r = q / p;
            if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
            else { if (r < t0) return false; if (r < t1) t1 = r; }
            return true;
        }

        private static SectorInfo[] Sectors(Source src, ushort district)
        {
            if (districts.TryGetValue(district, out SectorInfo[] found)) return found;
            string metr = src.WorldPath(district);
            if (metr == null) return null;
            SectorInfo[] parsed;
            try
            {
                byte[] bytes = src.ReadLoose(metr);
                parsed = bytes == null ? null : ParseMetr(bytes);
            }
            catch (Exception ex)
            {
                Output.WriteDebugLog("[SIGHT] " + metr + " unreadable: " + ex.Message);
                parsed = null;
            }
            districts[district] = parsed;
            return parsed;
        }

        private static SectorMesh Sector(Source src, ushort district, SectorInfo info, bool wait)
        {
            long key = ((long)district << 32) | (uint)info.Index;
            if (sectors.TryGetValue(key, out SectorMesh mesh))
            {
                mesh.LastUse = Interlocked.Increment(ref useClock);
                return mesh;
            }
            if (wait)
            {
                mesh = LoadSector(src, info);
                mesh.LastUse = Interlocked.Increment(ref useClock);
                sectors[key] = mesh;
                Trim();
                return mesh;
            }
            if (loading.TryAdd(key, 0))
            {
                Task.Run(() =>
                {
                    try
                    {
                        SectorMesh loaded = LoadSector(src, info);
                        loaded.LastUse = Interlocked.Increment(ref useClock);
                        if (ReferenceEquals(source, src)) sectors[key] = loaded;
                        Trim();
                    }
                    finally
                    {
                        loading.TryRemove(key, out _);
                    }
                });
            }
            return null;
        }

        private static void Trim()
        {
            if (sectors.Count <= SectorCacheLimit) return;
            var all = new List<KeyValuePair<long, SectorMesh>>(sectors);
            all.Sort((a, b) => a.Value.LastUse.CompareTo(b.Value.LastUse));
            for (int i = 0; i < all.Count - SectorCacheLimit; i++) sectors.TryRemove(all[i].Key, out _);
        }

        internal static SectorMesh LoadSector(Source src, SectorInfo info)
        {
            try
            {
                byte[] sid = src.Read(info.Sid);
                if (sid == null) return SectorMesh.Empty();
                var triangles = new List<float>();
                double[] corner = Translation(info.MinX, 0, info.MinZ);
                foreach (PrefabPlacement p in ParsePrefabPlacements(SidBuffer(sid, 1)))
                {
                    double[] prefab = QuarterTurnMatrix(p.Rotation, p.PivotX + info.MinX, p.PivotY, p.PivotZ + info.MinZ);
                    Append(triangles, Prefab(src, p.Rid), prefab);
                    foreach (PropPlacement prop in p.Props) Append(triangles, Prop(src, prop.Rid), Multiply(prefab, prop.Matrix));
                }
                foreach (PropPlacement prop in ParsePropPlacements(SidBuffer(sid, 6)))
                    Append(triangles, Prop(src, prop.Rid), Multiply(corner, prop.Matrix));
                SectorMesh mesh = SectorMesh.Build(triangles.ToArray());
                LoadInteriors(src, info, mesh);
                return mesh;
            }
            catch (Exception ex)
            {
                Output.WriteDebugLog("[SIGHT] sector " + info.Index + " unreadable: " + ex.Message);
                return SectorMesh.FailedMesh();
            }
        }

        private static void LoadInteriors(Source src, SectorInfo info, SectorMesh sector)
        {
            if (info.Sidi == 0) return;
            byte[] sidi = src.Read(info.Sidi);
            if (sidi == null) return;
            long readBefore = Interlocked.Read(ref interiorPrefabsRead);
            int missing = 0;
            long placedTriangles = 0;
            foreach (PrefabPlacement p in ParseInteriorPlacements(SidBuffer(sidi, 0)))
            {
                SectorMesh prefab = Interior(src, p.Rid);
                if (prefab == null || prefab.TriangleCount == 0) { missing++; continue; }
                double[] world = QuarterTurnMatrix(p.Rotation, p.PivotX + info.MinX, p.PivotY, p.PivotZ + info.MinZ);
                var placement = new InteriorPlacement { Rid = p.Rid, Mesh = prefab, Inverse = Invert(world) };
                prefab.Bounds(out double ax, out double ay, out double az, out double bx, out double by, out double bz);
                placement.MinX = placement.MinY = placement.MinZ = double.MaxValue;
                placement.MaxX = placement.MaxY = placement.MaxZ = double.MinValue;
                foreach (double cx in new[] { ax, bx })
                    foreach (double cy in new[] { ay, by })
                        foreach (double cz in new[] { az, bz })
                        {
                            double wx = world[0] * cx + world[1] * cy + world[2] * cz + world[3];
                            double wy = world[4] * cx + world[5] * cy + world[6] * cz + world[7];
                            double wz = world[8] * cx + world[9] * cy + world[10] * cz + world[11];
                            placement.MinX = Math.Min(placement.MinX, wx); placement.MaxX = Math.Max(placement.MaxX, wx);
                            placement.MinY = Math.Min(placement.MinY, wy); placement.MaxY = Math.Max(placement.MaxY, wy);
                            placement.MinZ = Math.Min(placement.MinZ, wz); placement.MaxZ = Math.Max(placement.MaxZ, wz);
                        }
                sector.Interiors.Add(placement);
                placedTriangles += prefab.TriangleCount;
            }
            if (sector.Interiors.Count > 0 || missing > 0)
                Output.WriteDebugLog(FormattableString.Invariant(
                    $"[SIGHT] sector {info.Index}: {sector.TriangleCount} exterior triangles, {sector.Interiors.Count} interior placements ({placedTriangles} placed triangles, {Interlocked.Read(ref interiorPrefabsRead) - readBefore} new .iprf read{(missing > 0 ? ", " + missing + " unreadable" : "")}); interiors read so far {Interlocked.Read(ref interiorPrefabsRead)} prefabs, {Interlocked.Read(ref interiorTrianglesRead)} triangles"));
        }

        private static SectorMesh Interior(Source src, uint rid)
        {
            if (interiorPrefabs.TryGetValue(rid, out WeakReference<SectorMesh> held) && held.TryGetTarget(out SectorMesh alive)) return alive;
            SectorMesh mesh;
            try
            {
                byte[] bytes = src.Read(rid);
                if (bytes == null) return null;
                mesh = SectorMesh.Build(IprfTriangles(bytes));
            }
            catch (Exception ex)
            {
                Output.WriteDebugLog("[SIGHT] interior " + rid.ToString("x8") + " unreadable: " + ex.Message);
                return null;
            }
            interiorPrefabs[rid] = new WeakReference<SectorMesh>(mesh);
            Interlocked.Increment(ref interiorPrefabsRead);
            Interlocked.Add(ref interiorTrianglesRead, mesh.TriangleCount);
            return mesh;
        }

        /// <summary>The inverse of a rigid 3x4 transform (rotation part orthonormal).</summary>
        internal static double[] Invert(double[] m)
        {
            // R^T and -R^T t.
            double[] o = { m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0 };
            o[3] = -(o[0] * m[3] + o[1] * m[7] + o[2] * m[11]);
            o[7] = -(o[4] * m[3] + o[5] * m[7] + o[6] * m[11]);
            o[11] = -(o[8] * m[3] + o[9] * m[7] + o[10] * m[11]);
            return o;
        }

        private static void Append(List<float> triangles, float[] local, double[] m)
        {
            if (local == null) return;
            for (int i = 0; i < local.Length; i += 3)
            {
                double x = local[i], y = local[i + 1], z = local[i + 2];
                triangles.Add((float)(m[0] * x + m[1] * y + m[2] * z + m[3]));
                triangles.Add((float)(m[4] * x + m[5] * y + m[6] * z + m[7]));
                triangles.Add((float)(m[8] * x + m[9] * y + m[10] * z + m[11]));
            }
        }

        private static float[] Prefab(Source src, uint rid) => prefabs.GetOrAdd(rid, r =>
        {
            byte[] bytes = src.Read(r);
            return bytes == null ? null : EprfTriangles(bytes);
        });

        private static float[] Prop(Source src, uint rid) => props.GetOrAdd(rid, r =>
        {
            try
            {
                byte[] bytes = src.Read(r);
                return bytes == null ? null : PropTriangles(bytes);
            }
            catch (Exception ex)
            {
                Output.WriteDebugLog("[SIGHT] prop " + r.ToString("x8") + " unreadable: " + ex.Message);
                return null;
            }
        });

        // 3x4 row-major affine matrices, as web/src/world/district.ts builds them.
        internal static double[] Translation(double x, double y, double z) => new double[] { 1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z };

        /// <summary>Quarter turn about +Y as the client places prefabs (client.dll 0x62111670), then a translation.</summary>
        internal static double[] QuarterTurnMatrix(int rotation, double x, double y, double z)
        {
            switch (rotation & 3)
            {
                case 1: return new double[] { 0, 0, 1, x, 0, 1, 0, y, -1, 0, 0, z };
                case 2: return new double[] { -1, 0, 0, x, 0, 1, 0, y, 0, 0, -1, z };
                case 3: return new double[] { 0, 0, -1, x, 0, 1, 0, y, 1, 0, 0, z };
                default: return Translation(x, y, z);
            }
        }

        internal static double[] QuaternionMatrix(double x, double y, double z, double w, double tx, double ty, double tz)
        {
            double n = Math.Sqrt(x * x + y * y + z * z + w * w);
            if (n == 0) n = 1;
            x /= n; y /= n; z /= n; w /= n;
            return new double[]
            {
                1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), tx,
                2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), ty,
                2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), tz,
            };
        }

        internal static double[] Multiply(double[] a, double[] b)
        {
            var o = new double[12];
            for (int r = 0; r < 3; r++)
                for (int c = 0; c < 4; c++)
                    o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c == 3 ? a[r * 4 + 3] : 0);
            return o;
        }

        // ---------------------------------------------------------------- formats

        private static uint U32(byte[] b, int p) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(p, 4));
        private static ushort U16(byte[] b, int p) => BinaryPrimitives.ReadUInt16LittleEndian(b.AsSpan(p, 2));
        private static short I16(byte[] b, int p) => BinaryPrimitives.ReadInt16LittleEndian(b.AsSpan(p, 2));
        private static float F32(byte[] b, int p) => BinaryPrimitives.ReadSingleLittleEndian(b.AsSpan(p, 4));

        private static string CString(byte[] b, int p)
        {
            int end = p;
            while (end < b.Length && b[end] != 0) end++;
            return Encoding.ASCII.GetString(b, p, end - p);
        }

        /// <summary>rezmap.ltb: rid -> pack name (flag 4) or loose path (flag 1), offset and size.</summary>
        internal static Dictionary<uint, RezRecord> ParseRezMap(byte[] b)
        {
            const int buckets = 1024, recordSize = 56;
            uint offBytes = U32(b, 0x14), blobBytes = U32(b, 0x18), recBytes = U32(b, 0x1c);
            if (offBytes % 4 != 0 || recBytes % recordSize != 0) throw new InvalidDataException("rezmap.ltb: bad header");
            int blob = 0x20 + (int)offBytes;
            var strings = new string[offBytes / 4];
            for (int i = 0; i < strings.Length; i++) strings[i] = CString(b, blob + (int)U32(b, 0x20 + i * 4));
            int bucketBase = blob + (int)blobBytes, recBase = bucketBase + buckets * 8;
            if (recBase + recBytes > b.Length) throw new InvalidDataException("rezmap.ltb: truncated");
            string Str(uint i) => i > 0 && i <= strings.Length ? strings[i - 1] : null;
            var records = new Dictionary<uint, RezRecord>((int)(recBytes / recordSize));
            for (int p = recBase; p < recBase + recBytes; p += recordSize)
            {
                uint rid = U32(b, p), flags = U32(b, p + 4);
                var r = new RezRecord { Flags = flags, Offset = U32(b, p + 48), Size = U32(b, p + 52) };
                if ((flags & 4) != 0) r.Pack = Str(U32(b, p + 8));
                else if ((flags & 1) != 0)
                {
                    var parts = new List<string>();
                    for (int k = 0; k < 9; k++)
                    {
                        uint n = U32(b, p + 8 + 4 * k);
                        if (n == 0) break;
                        string s = Str(n);
                        if (s != null) parts.Add(s);
                    }
                    r.Path = string.Join("/", parts);
                }
                records[rid] = r;
            }
            return records;
        }

        /// <summary>.metr: 'SINS' u32 size, u32 count, count x SCIN (path, index, grid, f32 min/max/size, rids).</summary>
        internal static SectorInfo[] ParseMetr(byte[] b)
        {
            int p = -1;
            for (int i = 0; i + 4 <= b.Length; i++)
                if (b[i] == (byte)'S' && b[i + 1] == (byte)'I' && b[i + 2] == (byte)'N' && b[i + 3] == (byte)'S') { p = i; break; }
            if (p < 0) throw new InvalidDataException("metr: no SINS");
            uint count = U32(b, p + 8);
            p += 12;
            var output = new SectorInfo[count];
            for (int i = 0; i < count; i++)
            {
                if (b[p] != (byte)'S' || b[p + 1] != (byte)'C' || b[p + 2] != (byte)'I' || b[p + 3] != (byte)'N')
                    throw new InvalidDataException("metr: expected SCIN");
                int end = p + 12 + (int)U32(b, p + 4);
                int q = p + 12;
                int length = U16(b, q);
                q += 2 + length;
                int index = U16(b, q);
                q += 2 + 12; // grid box
                var info = new SectorInfo
                {
                    Index = index,
                    MinX = F32(b, q), MinY = F32(b, q + 4), MinZ = F32(b, q + 8),
                    MaxX = F32(b, q + 12), MaxY = F32(b, q + 16), MaxZ = F32(b, q + 20),
                };
                q += 36; // min, max, size
                info.Sid = U32(b, q + 4); // SSR, SID, SIDI, SIDG, NAV, COD
                info.Sidi = U32(b, q + 8);
                output[i] = info;
                p = end;
            }
            return output;
        }

        /// <summary>OSID container: u32 @0x0c first buffer, then 10 buffers chained as (u32 length, u32 offset = here + 8).</summary>
        internal static ArraySegment<byte> SidBuffer(byte[] b, int wanted)
        {
            if (b.Length < 16 || b[0] != (byte)'O' || b[1] != (byte)'S' || b[2] != (byte)'I' || b[3] != (byte)'D')
                throw new InvalidDataException("sid: expected OSID");
            int p = (int)U32(b, 12);
            for (int i = 0; i < 10; i++)
            {
                int n = (int)U32(b, p), o = (int)U32(b, p + 4);
                if (o != p + 8 || o + n > b.Length) throw new InvalidDataException("sid: bad buffer " + i);
                if (i == wanted) return new ArraySegment<byte>(b, o, n);
                p = o + n;
            }
            throw new InvalidDataException("sid: no buffer " + wanted);
        }

        internal struct PrefabPlacement
        {
            public uint Rid;
            public float PivotX, PivotY, PivotZ;
            public int Rotation;
            public List<PropPlacement> Props;
        }

        /// <summary>A prop record: u32 rid, f32 pos[3], f32 quat[4] (x, y, z, w), bounds, tokens, kind, baked triangles.</summary>
        internal struct PropPlacement
        {
            public uint Rid;
            public double[] Matrix;
        }

        private static PropPlacement ReadProp(byte[] b, ref int p)
        {
            var prop = new PropPlacement
            {
                Rid = U32(b, p),
                Matrix = QuaternionMatrix(F32(b, p + 16), F32(b, p + 20), F32(b, p + 24), F32(b, p + 28),
                    F32(b, p + 4), F32(b, p + 8), F32(b, p + 12)),
            };
            p += 80 + (int)U32(b, p + 76) * 72;
            return prop;
        }

        /// <summary>.sid buffer 6: u32 count, u32 (unknown), prop records in the sector's frame.</summary>
        internal static List<PropPlacement> ParsePropPlacements(ArraySegment<byte> segment)
        {
            var output = new List<PropPlacement>();
            if (segment.Count == 0) return output;
            byte[] b = segment.Array;
            int p = segment.Offset, end = segment.Offset + segment.Count;
            uint count = U32(b, p);
            p += 8;
            for (int i = 0; i < count; i++) output.Add(ReadProp(b, ref p));
            if (p != end) throw new InvalidDataException("sid: bytes left after prop records");
            return output;
        }

        /// <summary>.sid buffer 1: exterior prefab instances (web/src/formats/sid.ts parsePrefabInstances).</summary>
        internal static List<PrefabPlacement> ParsePrefabPlacements(ArraySegment<byte> segment)
        {
            byte[] b = segment.Array;
            int p = segment.Offset, end = segment.Offset + segment.Count;
            var output = new List<PrefabPlacement>();
            if (segment.Count == 0) return output;
            uint count = U32(b, p);
            p += 4;
            for (int i = 0; i < count; i++)
            {
                var placement = new PrefabPlacement
                {
                    Rid = U32(b, p),
                    PivotX = I16(b, p + 4) * 10f, PivotY = I16(b, p + 6) * 10f, PivotZ = I16(b, p + 8) * 10f,
                    Rotation = U16(b, p + 22),
                };
                p += 4 + 18 + 2 + 2 + 4 + 2 + 64;            // rid, pivot/boxes, rotation, 0, unknown, instance, tokens
                p += 4 + (int)U32(b, p) * 8;                  // m x 8 bytes
                p += 4 + (int)U32(b, p) * 74;                 // game objects
                uint nested = U32(b, p);
                p += 8;
                placement.Props = new List<PropPlacement>((int)Math.Min(nested, 1024u));
                for (int k = 0; k < nested; k++) placement.Props.Add(ReadProp(b, ref p)); // prefab-local frame
                p += 4 + (int)U32(b, p) * 12;                 // d x 12 bytes
                if (b[p] != (byte)'I' || b[p + 1] != (byte)'S' || b[p + 2] != (byte)'H' || b[p + 3] != (byte)'D')
                    throw new InvalidDataException("sid: EPI " + i + ": expected ISHD");
                p += 12 + (int)U32(b, p + 8) + 4;             // ISHD tag, u32, u32 size, u32, body
                if (U32(b, p) != 0) throw new InvalidDataException("sid: EPI " + i + ": unexpected tail");
                p += 4;
                output.Add(placement);
            }
            if (p != end) throw new InvalidDataException("sid: bytes left after EPI records");
            return output;
        }

        /// <summary>
        /// .sidi buffer 0, interior prefab instances (web/src/formats/sidi.ts, byte-exact on every .sidi of the cities):
        /// u32 .iprf rid, i16 pivot[3], boxMin[3], boxMax[3] (tens, sector-local), u16 rotation, u16 0, u32 .imap rid,
        /// u16 flags; u32 n x 74-byte game objects; u32 a x 26 bytes; u32 c, u32, c prop records; u32 m x 8 bytes;
        /// u32 k x u16; u32 r rooms (16 tokens, u8, u16, u16, u16, ISHD block); u32 b x 12 bytes (room boxes); u32 t ISHD blocks.
        /// </summary>
        internal static List<PrefabPlacement> ParseInteriorPlacements(ArraySegment<byte> segment)
        {
            byte[] b = segment.Array;
            int p = segment.Offset, end = segment.Offset + segment.Count;
            var output = new List<PrefabPlacement>();
            if (segment.Count == 0) return output;
            uint count = U32(b, p);
            p += 4;
            for (int i = 0; i < count; i++)
            {
                var placement = new PrefabPlacement
                {
                    Rid = U32(b, p),
                    PivotX = I16(b, p + 4) * 10f, PivotY = I16(b, p + 6) * 10f, PivotZ = I16(b, p + 8) * 10f,
                    Rotation = U16(b, p + 22),
                    Props = new List<PropPlacement>(),
                };
                p += 32;
                p += 4 + (int)U32(b, p) * 74;
                p += 4 + (int)U32(b, p) * 26;
                uint props = U32(b, p);
                p += 8;
                for (int k = 0; k < props; k++) p += 80 + (int)U32(b, p + 76) * 72;
                p += 4 + (int)U32(b, p) * 8;
                p += 4 + (int)U32(b, p) * 2;
                uint rooms = U32(b, p);
                p += 4;
                for (int k = 0; k < rooms; k++) p = SkipIshd(b, p + 64 + 7, i);
                p += 4 + (int)U32(b, p) * 12;
                uint trailing = U32(b, p);
                p += 4;
                for (int k = 0; k < trailing; k++) p = SkipIshd(b, p, i);
                if (p > end) throw new InvalidDataException("sidi: IPI " + i + " overruns buffer 0");
                output.Add(placement);
            }
            if (p != end) throw new InvalidDataException("sidi: bytes left after IPI records");
            return output;
        }

        private static int SkipIshd(byte[] b, int p, int record)
        {
            if (b[p] != (byte)'I' || b[p + 1] != (byte)'S' || b[p + 2] != (byte)'H' || b[p + 3] != (byte)'D')
                throw new InvalidDataException("sidi: IPI " + record + ": expected ISHD");
            return p + 16 + (int)U32(b, p + 8);
        }

        /// <summary>
        /// Every room's RMSH (vertex format 0x33, 40 bytes) and GSRF (0x13, 32 bytes) mesh triangles of an .iprf, prefab-local.
        /// Container: a 0x800-byte table of (u32 offset, u32 size), entry 0 (0, 0), ending at the next (0, 0); entry 1 is the
        /// IPRF chunk file (boxes, portals, nav), entries 2+ one chunk file per room (web/src/formats/iprf.ts).
        /// </summary>
        internal static float[] IprfTriangles(byte[] b)
        {
            if (b.Length < 0x800) throw new InvalidDataException("iprf: short table");
            var triangles = new List<float>();
            for (int i = 2; i < 0x100; i++)
            {
                uint offset = U32(b, 8 * i), size = U32(b, 8 * i + 4);
                if (offset == 0 && size == 0) break;
                if (offset + (long)size > b.Length) throw new InvalidDataException("iprf: entry " + i + " overruns file");
                var room = new byte[size];
                Buffer.BlockCopy(b, (int)offset, room, 0, (int)size);
                CollectRoomMeshes(room, ChunkRoot(room), room.Length, triangles, false, 0);
            }
            return triangles.ToArray();
        }

        private static void CollectRoomMeshes(byte[] b, int start, int end, List<float> triangles, bool inMeshGroup, int depth)
        {
            if (depth > 32) throw new InvalidDataException("iprf: chunk tree too deep");
            for (int p = start; p + 12 <= end;)
            {
                string tag = Encoding.ASCII.GetString(b, p, 4);
                int size = (int)U32(b, p + 4);
                uint word = U32(b, p + 8);
                int payload = p + 12;
                if (payload + size > end) throw new InvalidDataException("iprf: chunk overruns parent");
                if ((word & 0x80000000) == 0)
                    CollectRoomMeshes(b, payload, payload + size, triangles, inMeshGroup || tag == "RMSH" || tag == "GSRF", depth + 1);
                else if (inMeshGroup && tag == "MESH") AddInteriorMesh(b, payload, size, triangles);
                p = payload + size;
            }
        }

        private static void AddInteriorMesh(byte[] b, int p, int size, List<float> triangles)
        {
            if (size < 28 || U16(b, p) == 0x7fff) return;
            int nv = (int)U32(b, p + 16), nt = (int)U32(b, p + 20), format = (int)U32(b, p + 24);
            int stride = format == 0x33 ? 40 : format == 0x13 ? 32 : 0;
            if (stride == 0) throw new InvalidDataException("iprf: vertex format 0x" + format.ToString("x"));
            if (28 + (long)nv * stride + nt * 6L + 64 != size) throw new InvalidDataException("iprf: MESH size mismatch");
            int vertices = p + 28, indices = vertices + nv * stride;
            for (int t = 0; t < nt * 3; t++)
            {
                int v = U16(b, indices + t * 2);
                if (v >= nv) throw new InvalidDataException("iprf: index out of range");
                int at = vertices + v * stride;
                triangles.Add(F32(b, at));
                triangles.Add(F32(b, at + 4));
                triangles.Add(F32(b, at + 8));
            }
        }

        /// <summary>The most detailed PLOD's triangles of an .eprf, as x,y,z triples (three per triangle), prefab-local.</summary>
        internal static float[] EprfTriangles(byte[] b)
        {
            int root = ChunkRoot(b);
            var triangles = new List<float>();
            int p = root;
            while (p + 12 <= b.Length)
            {
                string tag = Encoding.ASCII.GetString(b, p, 4);
                int size = (int)U32(b, p + 4);
                uint word = U32(b, p + 8);
                if (p + 12 + size > b.Length) throw new InvalidDataException("eprf: chunk overruns file");
                if (tag == "PLOD" && (word & 0x80000000) == 0)
                {
                    int lod = FirstLod(b, p + 12, p + 12 + size);
                    CollectMeshes(b, lod >= 0 ? lod : p + 12, lod >= 0 ? LodEnd(b, lod) : p + 12 + size, triangles, 0);
                    break; // the first PLOD is the most detailed
                }
                p += 12 + size;
            }
            return triangles.ToArray();
        }

        // A nested PLOD (PLOD{ PLOD{...} PLOD{...} }) keeps its levels as children; the first child is the most detailed.
        private static int FirstLod(byte[] b, int start, int end)
        {
            for (int p = start; p + 12 <= end; p += 12 + (int)U32(b, p + 4))
                if (b[p] == (byte)'P' && b[p + 1] == (byte)'L' && b[p + 2] == (byte)'O' && b[p + 3] == (byte)'D') return p + 12;
            return -1;
        }

        private static int LodEnd(byte[] b, int payload) => payload + (int)U32(b, payload - 8);

        private static void CollectMeshes(byte[] b, int start, int end, List<float> triangles, int depth)
        {
            if (depth > 32) throw new InvalidDataException("eprf: chunk tree too deep");
            for (int p = start; p + 12 <= end;)
            {
                int size = (int)U32(b, p + 4);
                uint word = U32(b, p + 8);
                int payload = p + 12;
                if (payload + size > end) throw new InvalidDataException("eprf: chunk overruns parent");
                bool leaf = (word & 0x80000000) != 0;
                if (!leaf) CollectMeshes(b, payload, payload + size, triangles, depth + 1);
                else if (b[p] == (byte)'M' && b[p + 1] == (byte)'E' && b[p + 2] == (byte)'S' && b[p + 3] == (byte)'H')
                    AddMesh(b, payload, size, triangles);
                p = payload + size;
            }
        }

        private static void AddMesh(byte[] b, int p, int size, List<float> triangles)
        {
            if (size < 28 || U16(b, p) == 0x7fff) return; // placeholder
            int nv = (int)U32(b, p + 16), nt = (int)U32(b, p + 20);
            if (28 + nv * 32 + nt * 6 + 64 != size) throw new InvalidDataException("eprf: MESH size mismatch");
            int vertices = p + 28, indices = vertices + nv * 32;
            for (int t = 0; t < nt * 3; t++)
            {
                int v = U16(b, indices + t * 2);
                if (v >= nv) throw new InvalidDataException("eprf: index out of range");
                int at = vertices + v * 32;
                triangles.Add(F32(b, at));
                triangles.Add(F32(b, at + 4));
                triangles.Add(F32(b, at + 8));
            }
        }

        /// <summary>
        /// A .prop's triangles (SIMP{ MESH{ SMSH... } }): each SMSH has a 40-byte header (u16 texture slot at 24, u32 raw
        /// size at 32, u32 packed size at 36) and then zlib data, or raw data, holding u32 size, u32 vertex count,
        /// u32 triangle count, u32 format 0x13, the vertices and u16 indices.
        /// </summary>
        internal static float[] PropTriangles(byte[] b)
        {
            var triangles = new List<float>();
            CollectSmsh(b, ChunkRoot(b), b.Length, triangles, 0);
            return triangles.ToArray();
        }

        private static void CollectSmsh(byte[] b, int start, int end, List<float> triangles, int depth)
        {
            if (depth > 32) throw new InvalidDataException("prop: chunk tree too deep");
            for (int p = start; p + 12 <= end;)
            {
                int size = (int)U32(b, p + 4);
                uint word = U32(b, p + 8);
                int payload = p + 12;
                if (payload + size > end) throw new InvalidDataException("prop: chunk overruns parent");
                if ((word & 0x80000000) == 0) CollectSmsh(b, payload, payload + size, triangles, depth + 1);
                else if (Encoding.ASCII.GetString(b, p, 4) == "SMSH" && size >= 40) AddSmsh(b, payload, size, triangles);
                p = payload + size;
            }
        }

        private static void AddSmsh(byte[] b, int p, int size, List<float> triangles)
        {
            int raw = (int)U32(b, p + 32), packed = (int)U32(b, p + 36);
            byte[] body = new byte[raw];
            if (b[p + 40] == 0x78)
            {
                if (40 + packed > size) throw new InvalidDataException("prop: SMSH packed size overruns");
                using var input = new MemoryStream(b, p + 40, packed);
                using var zlib = new System.IO.Compression.ZLibStream(input, System.IO.Compression.CompressionMode.Decompress);
                int read = 0;
                while (read < raw)
                {
                    int n = zlib.Read(body, read, raw - read);
                    if (n <= 0) break;
                    read += n;
                }
                if (read != raw) throw new InvalidDataException("prop: SMSH inflated short");
            }
            else
            {
                if (40 + raw > size) throw new InvalidDataException("prop: SMSH raw size overruns");
                Buffer.BlockCopy(b, p + 40, body, 0, raw);
            }
            if (raw < 16 || U32(body, 0) + 4 != raw) throw new InvalidDataException("prop: SMSH size field mismatch");
            int nv = (int)U32(body, 4), nt = (int)U32(body, 8);
            if (U32(body, 12) != 0x13) throw new InvalidDataException("prop: unsupported vertex format");
            if (16 + nv * 32 + nt * 6 > raw) throw new InvalidDataException("prop: SMSH truncated");
            int indices = 16 + nv * 32;
            for (int t = 0; t < nt * 3; t++)
            {
                int v = U16(body, indices + t * 2);
                if (v >= nv) throw new InvalidDataException("prop: index out of range");
                int at = 16 + v * 32;
                triangles.Add(F32(body, at));
                triangles.Add(F32(body, at + 4));
                triangles.Add(F32(body, at + 8));
            }
        }

        private static int ChunkRoot(byte[] b)
        {
            if (b.Length >= 0x20 && U32(b, 0x10) == 0xdabeef02) return 0x20;
            if (b.Length >= 0x8c && b[0] == b[0x80] && b[1] == b[0x81] && b[2] == b[0x82] && b[3] == b[0x83]) return 0x80;
            if (b.Length >= 0x8c && b[0x20] == 0xcc && b[0x7f] == 0xcc) return 0x80;
            return 0x20;
        }

        // ---------------------------------------------------------------- triangles

        /// <summary>One sector's world-space triangles under a bounding-volume hierarchy.</summary>
        internal sealed class SectorMesh
        {
            public long LastUse;
            public bool Failed;
            /// <summary>Interior prefabs placed in this sector (empty for an interior prefab's own hierarchy).</summary>
            public readonly List<InteriorPlacement> Interiors = new List<InteriorPlacement>();
            private float[] tris = Array.Empty<float>();   // 9 floats a triangle
            private Node[] nodes = Array.Empty<Node>();
            private int[] order = Array.Empty<int>();

            private struct Node
            {
                public float MinX, MinY, MinZ, MaxX, MaxY, MaxZ;
                public int Left, Right, Start, Count; // leaf when Count > 0
            }

            public int TriangleCount => tris.Length / 9;

            /// <summary>The hierarchy's bounds (all zero when empty).</summary>
            public void Bounds(out double minX, out double minY, out double minZ, out double maxX, out double maxY, out double maxZ)
            {
                if (nodes.Length == 0) { minX = minY = minZ = maxX = maxY = maxZ = 0; return; }
                Node n = nodes[0];
                minX = n.MinX; minY = n.MinY; minZ = n.MinZ; maxX = n.MaxX; maxY = n.MaxY; maxZ = n.MaxZ;
            }

            public static SectorMesh Empty() => new SectorMesh();
            public static SectorMesh FailedMesh() => new SectorMesh { Failed = true };

            public static SectorMesh Build(float[] triangles)
            {
                var mesh = new SectorMesh { tris = triangles };
                int n = triangles.Length / 9;
                if (n == 0) return mesh;
                mesh.order = new int[n];
                var centre = new float[n * 3];
                for (int i = 0; i < n; i++)
                {
                    mesh.order[i] = i;
                    for (int a = 0; a < 3; a++)
                        centre[i * 3 + a] = (triangles[i * 9 + a] + triangles[i * 9 + 3 + a] + triangles[i * 9 + 6 + a]) / 3;
                }
                var list = new List<Node>(2 * n / 4 + 1);
                mesh.BuildNode(list, centre, 0, n);
                mesh.nodes = list.ToArray();
                return mesh;
            }

            private int BuildNode(List<Node> list, float[] centre, int start, int count)
            {
                var node = new Node { MinX = float.MaxValue, MinY = float.MaxValue, MinZ = float.MaxValue,
                    MaxX = float.MinValue, MaxY = float.MinValue, MaxZ = float.MinValue };
                float cMinX = float.MaxValue, cMinY = float.MaxValue, cMinZ = float.MaxValue;
                float cMaxX = float.MinValue, cMaxY = float.MinValue, cMaxZ = float.MinValue;
                for (int i = start; i < start + count; i++)
                {
                    int t = order[i] * 9;
                    for (int v = 0; v < 9; v += 3)
                    {
                        node.MinX = Math.Min(node.MinX, tris[t + v]); node.MaxX = Math.Max(node.MaxX, tris[t + v]);
                        node.MinY = Math.Min(node.MinY, tris[t + v + 1]); node.MaxY = Math.Max(node.MaxY, tris[t + v + 1]);
                        node.MinZ = Math.Min(node.MinZ, tris[t + v + 2]); node.MaxZ = Math.Max(node.MaxZ, tris[t + v + 2]);
                    }
                    int c = order[i] * 3;
                    cMinX = Math.Min(cMinX, centre[c]); cMaxX = Math.Max(cMaxX, centre[c]);
                    cMinY = Math.Min(cMinY, centre[c + 1]); cMaxY = Math.Max(cMaxY, centre[c + 1]);
                    cMinZ = Math.Min(cMinZ, centre[c + 2]); cMaxZ = Math.Max(cMaxZ, centre[c + 2]);
                }
                int index = list.Count;
                list.Add(node);
                if (count <= 8)
                {
                    node.Start = start; node.Count = count;
                    list[index] = node;
                    return index;
                }
                int axis = cMaxX - cMinX >= cMaxY - cMinY && cMaxX - cMinX >= cMaxZ - cMinZ ? 0 : cMaxY - cMinY >= cMaxZ - cMinZ ? 1 : 2;
                Array.Sort(order, start, count, Comparer<int>.Create((a, b) => centre[a * 3 + axis].CompareTo(centre[b * 3 + axis])));
                int half = count / 2;
                node.Left = BuildNode(list, centre, start, half);
                node.Right = BuildNode(list, centre, start + half, count - half);
                list[index] = node;
                return index;
            }

            /// <summary>Whether the segment crosses any triangle strictly between its ends.</summary>
            public bool Hits(double x, double y, double z, double tx, double ty, double tz)
            {
                if (nodes.Length == 0) return false;
                double dx = tx - x, dy = ty - y, dz = tz - z;
                double ix = dx != 0 ? 1 / dx : double.PositiveInfinity, iy = dy != 0 ? 1 / dy : double.PositiveInfinity,
                    iz = dz != 0 ? 1 / dz : double.PositiveInfinity;
                var stack = new Stack<int>();
                stack.Push(0);
                while (stack.Count > 0)
                {
                    Node node = nodes[stack.Pop()];
                    if (!SegmentHitsBox(x, y, z, ix, iy, iz, node)) continue;
                    if (node.Count > 0)
                    {
                        for (int i = node.Start; i < node.Start + node.Count; i++)
                            if (SegmentHitsTriangle(x, y, z, dx, dy, dz, order[i] * 9)) return true;
                        continue;
                    }
                    stack.Push(node.Left);
                    stack.Push(node.Right);
                }
                return false;
            }

            private static bool SegmentHitsBox(double x, double y, double z, double ix, double iy, double iz, Node n)
            {
                double t0 = 0, t1 = 1;
                return Slab(x, ix, n.MinX, n.MaxX, ref t0, ref t1) && Slab(y, iy, n.MinY, n.MaxY, ref t0, ref t1) &&
                       Slab(z, iz, n.MinZ, n.MaxZ, ref t0, ref t1);
            }

            private static bool Slab(double origin, double inverse, float min, float max, ref double t0, ref double t1)
            {
                if (double.IsInfinity(inverse)) return origin >= min && origin <= max;
                double a = (min - origin) * inverse, b = (max - origin) * inverse;
                if (a > b) (a, b) = (b, a);
                if (a > t0) t0 = a;
                if (b < t1) t1 = b;
                return t0 <= t1;
            }

            // Moller-Trumbore, both faces; hits at the very ends (t within 1e-4) don't count.
            private bool SegmentHitsTriangle(double x, double y, double z, double dx, double dy, double dz, int t)
            {
                double ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
                double e1x = tris[t + 3] - ax, e1y = tris[t + 4] - ay, e1z = tris[t + 5] - az;
                double e2x = tris[t + 6] - ax, e2y = tris[t + 7] - ay, e2z = tris[t + 8] - az;
                double px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
                double det = e1x * px + e1y * py + e1z * pz;
                if (Math.Abs(det) < 1e-9) return false;
                double inv = 1 / det;
                double sx = x - ax, sy = y - ay, sz = z - az;
                double u = (sx * px + sy * py + sz * pz) * inv;
                if (u < 0 || u > 1) return false;
                double qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
                double v = (dx * qx + dy * qy + dz * qz) * inv;
                if (v < 0 || u + v > 1) return false;
                double hit = (e2x * qx + e2y * qy + e2z * qz) * inv;
                return hit > 1e-4 && hit < 1 - 1e-4;
            }
        }
    }
}
