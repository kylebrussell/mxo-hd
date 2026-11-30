using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class SubwayLifecycleParityMode : NativeQaMode
{
    private const int TaborX = 80400, TaborY = -705, TaborZ = 48500;
    private const uint Owner = 110;
    private const string Helper = "QAFriend";

    public override string Name => "subway-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        TaborX,
        TaborZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET districtId=1,x={TaborX},y={TaborY},z={TaborZ},rotation=192 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET districtId=1,x={TaborX},y={TaborY},z={TaborZ},rotation=192 WHERE handle='{Helper}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified Tabor Park Yellow Line subway platform NAV: CSR ({TaborX},{TaborY},{TaborZ}) beside subway car (GOID 6568).",
            "Step 1 (open & cancel): Click/use the Tabor Park subway car (80 c7 ... 02 00) -> confirm the Subway Map opens (81 3a) and the departure countdown ticks (81 3e). Click Cancel (81 3b) -> confirm the map closes cleanly.",
            "Step 2 (walk-away auto-abort OR ride): Re-open the subway car (81 3a), then either walk up the stairs/corridor >40 m away while the map is open (confirm automatic 81 3e 00 'missed the train' close) OR pick Downtown - South Vauxton (81 3c) -> confirm clean world reload (81 07 -> 81 08 -> 06 -> 05) onto the South Vauxton platform, 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        string data = Path.Combine(context.RepositoryRoot!, "data");
        NavMesh.UseDirectory(Path.Combine(data, "navmesh"));
        SubwayNetwork.Load(Path.Combine(data, "subway_network.csv"));
        SubwayStation? tabor = SubwayNetwork.Get(12, 4, 3);
        SubwayStation? southVauxton = SubwayNetwork.Get(7, 2, 0);
        Check.That(tabor?.IsStation == true && southVauxton?.IsStation == true, "Tabor Park and South Vauxton Yellow Line stations exist");
        Check.That(NavMesh.Project(1, tabor!.x, tabor.y + 95, tabor.z, out _, 400), "Tabor Park platform lands on NAV");

        var helper = await HeadlessPlayer.LoginAsync(context.Address, Helper, Helper);
        context.Helpers.Add(Helper, helper);
        await helper.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, helper);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveSubwayLifecycleParityAsync(probe, context.OwnedDatabase!);
        }
        return Array.Empty<byte>();
    }
}
