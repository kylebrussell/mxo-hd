using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class AtomicHardlineUploadMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Character = 110;

    public override string Name => "hardline-upload-atomic";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] { """
        UPDATE characters SET y=495,rotation=128 WHERE charId=110;
        DELETE FROM inventory WHERE charId=110 AND slot BETWEEN 1 AND 96;
        INSERT INTO inventory(charId,goid,slot,count,purity) VALUES
            (110,512,1,1,0),(110,531,2,1,0),(110,7333,3,3,0),(110,7332,4,10,0);
        """, Scenarios.HardlineUploadArchiveSql(Character) }, Array.Empty<string>(),
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central NAV (17000,495,2300) beside booth 152. No teleport. Bag 3 is Code Bit 2 x3. Bag 4 is Code Bit 1 x10.",
            "Right-click the booth and choose Upload. A disclosed CHECK on the disposable archive refuses the new ten-Bit row after the bag changes and an earlier archive update. Expect 81 18 00 00 9c 02 00 0c, 'Item(s) could not be uploaded!', and 'Your Code Bits and fragments were kept.' Both bag stacks stay. No 5e/5f/69 from Upload.",
            "Dismiss Upload Status. Right-click raw bag slot 4 > Split Quantity... > Choose Amount: 1 > OK, then click empty raw slot 5. Right-click and Recycle only the single bit in slot 5. Bag 4 should show nine.",
            "Choose booth Upload again. Expect 5f for bag 3 and 4, 69 00 for archive slot 518 growing from five to eight Code Bit 2, one 5e with nine Code Bit 1 in a free archive slot, and 81 18 00 00 00 00 00 00. The other Code Bit 2 row stays at eight.",
            "Dismiss Upload Status and Upload once more. Expect the ordinary hardline result 81 18 00 00 0d 00 00 98. No bag or archive changes."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        string data = Path.Combine(context.RepositoryRoot!, "data");
        NavMesh.UseDirectory(Path.Combine(data, "navmesh"));
        HardlineNetwork.Load(Path.Combine(data, "hardline_network.csv"));
        var booth = HardlineNetwork.Get(1, 152);
        Check.That(booth != null && booth.spotX == X && booth.spotY == Y && booth.spotZ == Z &&
            NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "CSR starts at the verified outdoor Mara Central hardline stand");
        Check.Equal(2L, await db.LongAsync("SELECT COUNT(*) FROM inventory WHERE charId=110 " +
            "AND ((slot=3 AND goid=7333 AND count=3) OR (slot=4 AND goid=7332 AND count=10))"),
            "Both outgoing stacks are seeded");
        Check.Equal(1L, await db.LongAsync("SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS " +
            "WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='char_abilities' AND CONSTRAINT_NAME='qa_hardline_upload'"),
            "The disposable archive has the disclosed late upload fault");
        if (context.StockProbe is { } player)
        {
            await player.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, player);
            await Scenarios.ProveAtomicHardlineUploadAsync(player, db);
        }
        return Array.Empty<byte>();
    }
}
