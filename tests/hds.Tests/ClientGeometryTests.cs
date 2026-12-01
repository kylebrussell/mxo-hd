using System.Text;
using hds;

namespace hds.Tests;

/// <summary>
/// Synthetic .metr/.sid/.eprf/rezmap files in the layouts of web/docs/FORMATS.md, so the eye-line reader is tested
/// without a client install. A local check against a real install runs only when MXO_INSTALL is set.
/// </summary>
[Collection("ClientGeometry")]
public class ClientGeometryTests : IDisposable
{
    private const uint SidRid = 0x30000001, EprfRid = 0x04000002;
    // A district no real world uses, so parallel tests elsewhere never see this fake wall.
    private const ushort District = 999;

    public void Dispose() => ClientGeometry.UseSource(null);

    private sealed class Fake : ClientGeometry.Source
    {
        public readonly Dictionary<uint, byte[]> Packed = new();
        public readonly Dictionary<string, byte[]> Loose = new();
        public override byte[] Read(uint rid) => Packed.TryGetValue(rid, out var b) ? b : null!;
        public override byte[] ReadLoose(string path) => Loose.TryGetValue(path, out var b) ? b : null!;
        public override string WorldPath(ushort district) => district == District ? "test/test.metr" : null!;
    }

    private static void U32(List<byte> o, uint v) => o.AddRange(BitConverter.GetBytes(v));
    private static void U16(List<byte> o, ushort v) => o.AddRange(BitConverter.GetBytes(v));
    private static void I16(List<byte> o, short v) => o.AddRange(BitConverter.GetBytes(v));
    private static void F32(List<byte> o, float v) => o.AddRange(BitConverter.GetBytes(v));
    private static void Tag(List<byte> o, string t) => o.AddRange(Encoding.ASCII.GetBytes(t));

    private static byte[] Chunk(string tag, byte[] payload, bool leaf, uint children = 0)
    {
        var o = new List<byte>();
        Tag(o, tag); U32(o, (uint)payload.Length); U32(o, leaf ? 0x80000000u : children);
        o.AddRange(payload);
        return o.ToArray();
    }

    private static byte[] MeshChunk(float[][] quad)
    {
        var mesh = new List<byte>();
        mesh.Add(0); mesh.Add(0); U16(mesh, 0); U32(mesh, 0); U32(mesh, 0xffffffff); U32(mesh, 0);
        U32(mesh, 4); U32(mesh, 2); U32(mesh, 0x13);
        foreach (var v in quad) { F32(mesh, v[0]); F32(mesh, v[1]); F32(mesh, v[2]); for (int i = 0; i < 5; i++) F32(mesh, 0); }
        foreach (ushort i in new ushort[] { 0, 1, 2, 0, 2, 3 }) U16(mesh, i);
        mesh.AddRange(new byte[64]);
        return Chunk("MESH", mesh.ToArray(), true);
    }

    private static byte[] Lod(float distance, params byte[][] meshes)
    {
        var group = new List<byte>();
        foreach (byte[] m in meshes) group.AddRange(m);
        var body = new List<byte>(Chunk("DATA", BitConverter.GetBytes(distance), true));
        body.AddRange(Chunk("GRUP", group.ToArray(), false, (uint)meshes.Length));
        return Chunk("PLOD", body.ToArray(), false, 2);
    }

    // A placeholder mesh (first u16 0x7fff) carries no geometry and must be skipped.
    private static readonly byte[] Placeholder = Chunk("MESH", new byte[] { 0xff, 0x7f }.Concat(new byte[30]).ToArray(), true);

    /// <summary>
    /// An .eprf whose most detailed PLOD holds <paramref name="quad"/>. Nested, a second coarser level holds
    /// <paramref name="coarse"/>, which must be ignored.
    /// </summary>
    internal static byte[] Eprf(float[][] quad, float[][]? coarse = null)
    {
        var file = new List<byte>();
        Tag(file, "EPRF"); U32(file, 0); U32(file, 0); U32(file, 0); U32(file, 0xdabeef02); file.AddRange(new byte[12]);
        byte[] detailed = Lod(0, Placeholder, MeshChunk(quad));
        if (coarse != null)
        {
            var both = new List<byte>(detailed);
            both.AddRange(Lod(5000, MeshChunk(coarse)));
            file.AddRange(Chunk("PLOD", both.ToArray(), false, 2));
        }
        else file.AddRange(detailed);
        file.AddRange(Chunk("EPPL", new byte[] { 1, 0 }, true));
        return file.ToArray();
    }

    /// <summary>An OSID file whose buffer 1 places the prefab once (pivot in tens of units).</summary>
    internal static byte[] Sid(uint prefab, short pivotX, short pivotY, short pivotZ, ushort rotation, byte[]? sectorProps = null)
    {
        var epi = new List<byte>();
        U32(epi, 1);
        U32(epi, prefab);
        I16(epi, pivotX); I16(epi, pivotY); I16(epi, pivotZ);
        for (int i = 0; i < 6; i++) I16(epi, 0);
        U16(epi, rotation); U16(epi, 0); U32(epi, 0); U16(epi, 7);
        epi.AddRange(new byte[64]);
        U32(epi, 0);                 // m
        U32(epi, 0);                 // game objects
        U32(epi, 1); U32(epi, 0);    // one nested prop with one baked triangle
        U32(epi, 0x99); epi.AddRange(new byte[72]); U32(epi, 1); epi.AddRange(new byte[72]);
        U32(epi, 0);                 // d
        Tag(epi, "ISHD"); U32(epi, 0); U32(epi, 3); U32(epi, 0); epi.AddRange(new byte[3]);
        U32(epi, 0);
        var file = new List<byte>();
        Tag(file, "OSID"); U32(file, 0x115); U32(file, 0); U32(file, 16);
        for (int i = 0; i < 10; i++)
        {
            byte[] buffer = i == 1 ? epi.ToArray() : i == 6 && sectorProps != null ? sectorProps : Array.Empty<byte>();
            U32(file, (uint)buffer.Length); U32(file, (uint)(file.Count + 4));
            file.AddRange(buffer);
        }
        return file.ToArray();
    }

    internal static byte[] Metr(float minX, float minZ, float maxX, float maxZ, uint sid)
    {
        var scin = new List<byte>();
        byte[] path = Encoding.ASCII.GetBytes("worlds\\test\\test_0");
        U16(scin, (ushort)path.Length); scin.AddRange(path);
        U16(scin, 0);
        for (int i = 0; i < 6; i++) I16(scin, 0);
        foreach (float f in new[] { minX, -1000f, minZ, maxX, 5000f, maxZ, maxX - minX, 6000f, maxZ - minZ }) F32(scin, f);
        U32(scin, 1); U32(scin, sid); U32(scin, 0); U32(scin, 0); U32(scin, 0); U32(scin, 0);
        var file = new List<byte>();
        Tag(file, "METR"); U32(file, 0); U32(file, 0);
        Tag(file, "SINS"); U32(file, 0); U32(file, 1);
        Tag(file, "SCIN"); U32(file, (uint)scin.Count); U32(file, 0);
        file.AddRange(scin);
        return file.ToArray();
    }

    // A 10 m wide, 6 m tall wall along x = 0 (prefab-local), from z = -500 to 500, standing on y = 0.
    private static readonly float[][] Wall =
    {
        new[] { 0f, 0f, -500f }, new[] { 0f, 600f, -500f }, new[] { 0f, 600f, 500f }, new[] { 0f, 0f, 500f },
    };

    /// <summary>.sid buffer 6 with one prop at <paramref name="x"/>,<paramref name="z"/> (sector-local), turned by a quaternion about Y.</summary>
    internal static byte[] SectorProps(uint rid, float x, float z, float yawDegrees)
    {
        var o = new List<byte>();
        U32(o, 1); U32(o, 0);
        U32(o, rid); F32(o, x); F32(o, 0); F32(o, z);
        double half = yawDegrees * Math.PI / 360;
        F32(o, 0); F32(o, (float)Math.Sin(half)); F32(o, 0); F32(o, (float)Math.Cos(half));
        o.AddRange(new byte[24 + 16 + 4]);
        U32(o, 0);
        return o.ToArray();
    }

    /// <summary>A .prop (SIMP{ MESH{ SMSH } }) holding one zlib-packed quad.</summary>
    internal static byte[] Prop(float[][] quad)
    {
        var body = new List<byte>();
        U32(body, (uint)(12 + 4 * 32 + 6 * 2)); U32(body, 4); U32(body, 2); U32(body, 0x13);
        foreach (var v in quad) { F32(body, v[0]); F32(body, v[1]); F32(body, v[2]); for (int i = 0; i < 5; i++) F32(body, 0); }
        foreach (ushort i in new ushort[] { 0, 1, 2, 0, 2, 3 }) U16(body, i);
        using var packed = new MemoryStream();
        using (var z = new System.IO.Compression.ZLibStream(packed, System.IO.Compression.CompressionLevel.Optimal, true))
            z.Write(body.ToArray());
        var smsh = new List<byte>(new byte[12]);
        F32(smsh, -1); F32(smsh, -1); F32(smsh, -1);
        U16(smsh, 0); smsh.AddRange(Enumerable.Repeat((byte)0xff, 6));
        U32(smsh, (uint)body.Count); U32(smsh, (uint)packed.Length);
        smsh.AddRange(packed.ToArray());
        byte[] mesh = Chunk("MESH", Chunk("SMSH", smsh.ToArray(), true), false, 1);
        var simpBody = new List<byte>(Chunk("DIMS", new byte[24], true));
        simpBody.AddRange(mesh);
        var file = new List<byte>();
        Tag(file, "SIMP"); U32(file, 0); U32(file, 0); U32(file, 0); U32(file, 0xdabeef02); file.AddRange(new byte[12]);
        file.AddRange(Chunk("SIMP", simpBody.ToArray(), false, 2));
        return file.ToArray();
    }

    private static void UseWorld(byte[] eprf, short pivotX = 0, short pivotZ = 0, ushort rotation = 0)
    {
        var fake = new Fake();
        fake.Loose["test/test.metr"] = Metr(10000, 20000, 20000, 30000, SidRid);
        fake.Packed[SidRid] = Sid(EprfRid, pivotX, 0, pivotZ, rotation);
        fake.Packed[EprfRid] = eprf;
        ClientGeometry.UseSource(fake);
    }

    [Fact]
    public void AWallOverContinuousFloorBlocksTheEyeLine()
    {
        // Sector corner (10000, 20000); pivot 500,0,500 tens -> wall at world x = 15000, z 24500..25500.
        UseWorld(Eprf(Wall), 500, 500);
        Assert.False(ClientGeometry.Clear(District, 14000, 165, 25000, 16000, 165, 25000, wait: true));
        Assert.True(ClientGeometry.Clear(District, 14000, 165, 26000, 16000, 165, 26000, wait: true));   // past its end
        Assert.True(ClientGeometry.Clear(District, 14000, 700, 25000, 16000, 700, 25000, wait: true));   // over its top
        Assert.True(ClientGeometry.Clear(District, 14000, 165, 25000, 14900, 165, 25000, wait: true));   // stops short
    }

    [Fact]
    public void PlacementQuarterTurnsThePrefabAsTheClientDoes()
    {
        // Rotation 1 maps local (x, z) to (z, -x): the wall now runs along x at world z = 25000.
        UseWorld(Eprf(Wall), 500, 500, rotation: 1);
        Assert.True(ClientGeometry.Clear(District, 14000, 165, 25200, 16000, 165, 25200, wait: true));
        Assert.False(ClientGeometry.Clear(District, 15000, 165, 24000, 15000, 165, 26000, wait: true));
    }

    [Fact]
    public void ASectorPropBlocksWithItsQuaternionPose()
    {
        const uint PropRid = 0x05000003;
        var fake = new Fake();
        fake.Loose["test/test.metr"] = Metr(10000, 20000, 20000, 30000, SidRid);
        // An empty prefab, and a 10 m fence prop along local z turned 90 degrees about Y: it then runs along x.
        fake.Packed[SidRid] = Sid(EprfRid, 0, 0, 0, 0, SectorProps(PropRid, 5000, 5000, 90));
        fake.Packed[EprfRid] = Eprf(new[] { new[] { 0f, -900f, 0f }, new[] { 0f, -800f, 0f }, new[] { 1f, -800f, 0f }, new[] { 1f, -900f, 0f } });
        fake.Packed[PropRid] = Prop(Wall);
        ClientGeometry.UseSource(fake);
        // The fence is at world z = 25000, x 14500..15500.
        Assert.False(ClientGeometry.Clear(District, 15000, 165, 24000, 15000, 165, 26000, wait: true));
        Assert.True(ClientGeometry.Clear(District, 14000, 165, 25000 + 100, 16000, 165, 25000 + 100, wait: true));
    }

    [Fact]
    public void OnlyTheMostDetailedLevelOfANestedPrefabCounts()
    {
        float[][] farWall = Wall.Select(v => new[] { v[0] + 300, v[1], v[2] }).ToArray();
        UseWorld(Eprf(Wall, farWall), 500, 500);
        Assert.False(ClientGeometry.Clear(District, 14000, 165, 25000, 16000, 165, 25000, wait: true));
        Assert.True(ClientGeometry.Clear(District, 15100, 165, 25000, 15500, 165, 25000, wait: true)); // crosses only the coarse wall
    }

    [Fact]
    public void UnknownWithoutAnInstallOrForAnUnmappedWorld()
    {
        ClientGeometry.UseSource(null);
        Assert.Null(ClientGeometry.Clear(District, 0, 0, 0, 100, 0, 0, wait: true));
        UseWorld(Eprf(Wall), 500, 500);
        Assert.Null(ClientGeometry.Clear(1, 14000, 165, 25000, 16000, 165, 25000, wait: true));
    }

    [Fact]
    public void ASectorStillLoadingAnswersUnknownThenLoads()
    {
        UseWorld(Eprf(Wall), 500, 500);
        Assert.Null(ClientGeometry.Clear(District, 14000, 165, 25000, 16000, 165, 25000));
        bool? answer = null;
        for (int i = 0; i < 200 && answer == null; i++)
        {
            Thread.Sleep(10);
            answer = ClientGeometry.Clear(District, 14000, 165, 25000, 16000, 165, 25000);
        }
        Assert.False(answer);
    }

    [Fact]
    public void ACorruptSectorFallsBackToUnknown()
    {
        var fake = new Fake();
        fake.Loose["test/test.metr"] = Metr(10000, 20000, 20000, 30000, SidRid);
        fake.Packed[SidRid] = new byte[] { 1, 2, 3 };
        ClientGeometry.UseSource(fake);
        Assert.Null(ClientGeometry.Clear(District, 14000, 165, 25000, 16000, 165, 25000, wait: true));
    }

    [Fact]
    public void ManyTrianglesStillAnswerExactly()
    {
        // A field of 2,000 small posts; the line threads between two rows and then hits one.
        var tris = new List<float>();
        for (int i = 0; i < 2000; i++)
        {
            float x = (i % 50) * 100, z = (i / 50) * 100;
            tris.AddRange(new[] { x, 0f, z, x, 300f, z, x + 10, 300f, z });
            tris.AddRange(new[] { x, 0f, z, x + 10, 300f, z, x + 10, 0f, z });
        }
        var mesh = ClientGeometry.SectorMesh.Build(tris.ToArray());
        Assert.Equal(4000, mesh.TriangleCount);
        Assert.False(mesh.Hits(-50, 150, 50, 6000, 150, 50));  // between rows z = 0 and 100
        Assert.True(mesh.Hits(5, 150, -50, 5, 150, 150));     // straight through the post at x 0..10, z 0 and 100
    }

    [Fact]
    public void RezMapIndexesPackedAndLooseResources()
    {
        var strings = new[] { "worlds_5d.pkb", "resource", "worlds", "a.metr" };
        var blob = new List<byte>(); var offsets = new List<byte>();
        foreach (string s in strings) { U32(offsets, (uint)blob.Count); blob.AddRange(Encoding.ASCII.GetBytes(s)); blob.Add(0); }
        var records = new List<byte>();
        void Record(uint rid, uint flags, uint[] names, uint offset, uint size)
        {
            U32(records, rid); U32(records, flags);
            for (int k = 0; k < 9; k++) U32(records, k < names.Length ? names[k] : 0);
            U32(records, 0); U32(records, offset); U32(records, size);
        }
        Record(0x30000001, 4, new uint[] { 1 }, 1234, 56);
        Record(0x70000002, 1, new uint[] { 2, 3, 4 }, 0, 9);
        var file = new List<byte>();
        U32(file, 0x00050019); file.AddRange(new byte[16]);
        U32(file, (uint)offsets.Count); U32(file, (uint)blob.Count); U32(file, (uint)records.Count);
        file.AddRange(offsets); file.AddRange(blob);
        for (int b = 0; b < 1024; b++) { U32(file, 0); U32(file, b == 1 ? 2u : 0u); }
        file.AddRange(records);
        var map = ClientGeometry.ParseRezMap(file.ToArray());
        Assert.Equal("worlds_5d.pkb", map[0x30000001].Pack);
        Assert.Equal(1234u, map[0x30000001].Offset);
        Assert.Equal("resource/worlds/a.metr", map[0x70000002].Path);
    }

    [Fact]
    public void RealInstallSlumsLoadsWhenConfigured()
    {
        string? root = Environment.GetEnvironmentVariable(ClientGeometry.InstallVariable);
        if (string.IsNullOrEmpty(root) || !File.Exists(Path.Combine(root, "rezmap.ltb"))) return; // CI has no install
        ClientGeometry.UseSource(null);
        ClientGeometry.ResetForInstall();
        Assert.True(ClientGeometry.Available);
        // The combat-depth fixtures, at eye height (positions + 70). sightclear: two metres of open street.
        Assert.True(ClientGeometry.Clear(1, 23828.3, 1365, 13984.9, 23828.3, 1365, 14184.9, wait: true));
        // sightgap: the owner stands indoors, where interiors are not loaded, so the eye line misses everything; detection
        // then keeps the floor path (CombatSight.Check).
        Assert.True(ClientGeometry.Clear(1, 23828.3, 1365, 13984.9, 23540.7, 1365, 15548.3, wait: true));
        // eyeblock: a continuous floor path, but a prop crosses the eye line.
        Assert.False(ClientGeometry.Clear(1, 12864.9, 965, -5039.4, 13843.4, 965, -5446.9, wait: true));
        // eyegap: outdoors across a nav-mesh hole; nothing in the eye line.
        Assert.True(ClientGeometry.Clear(1, 11535.1, 965, -4889.6, 12371.3, 965, -4996.0, wait: true));
    }
}
