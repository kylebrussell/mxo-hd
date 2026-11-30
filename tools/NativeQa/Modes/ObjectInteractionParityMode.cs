using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class ObjectInteractionParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "object-interaction-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot=3;",
            $"INSERT INTO inventory(charId,goid,slot,purity,count,created) VALUES({Owner},{Scenarios.ObjectInteractionParityBit},3,0,2,NOW());"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing north toward the Mara Central hardline booth (17000,545,2200) flanked by park benches (6581) at (16852,545,2150) & (17151,545,2152), with {Friend} at ({FriendX},{Y},{Z}).",
            "Click / right-click a park bench beside the Mara Central hardline booth -> confirm ZERO Elevator Floor panel pops up (81 3f) and ZERO 'Enviroment Type ID' debug modals appear.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"object-interaction\",\"step\":\"probe-non-booth\"}} -> {Friend} probes bench 6581, missing static id, non-booth static/dynamic upload/LA-exit/sync/unknown actions, and truncated packets -> helper confirms zero 81 3f, zero 80 fd, zero 81 18, zero debug modals, and no crash.",
            "Right-click the Mara Central hardline booth in front of CSR and choose Upload -> confirm genuine booth upload succeeds (81 18 with status 00 00 00 00, clearing bag slot 3 Code Bit) with zero stray debug modals."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveObjectInteractionParityAsync(probe, friend, context.OwnedDatabase!);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for object-interaction actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "probe-non-booth" => Scenarios.HelperProbeNonBoothInteractionsAsync(actor, "CSR_Tester"),
            _ => throw new ArgumentException("Use step probe-non-booth.")
        };
    }
}
