using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class HardlineTeleportParityMode : NativeQaMode
{
    private const int StartX = 7800, StartY = 95, StartZ = 13795;
    private const uint Owner = 110;

    public override string Name => "hardline-teleport-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        StartX,
        StartZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={StartY},rotation=192 WHERE charId={Owner};"
        },
        Array.Empty<string>(),
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Northwest hardline booth (HL 49) at ({StartX},{StartY},{StartZ}).",
            "Right-click the Mara Northwest hardline booth -> Hardline (or Enter Hardline) -> select Downtown > South Vauxton Central (sends 81 8e) -> confirm NO debug MODAL dialog ('User wants teleport from : HL ID: ...') pops up and CSR loads cleanly into Downtown South Vauxton Central.",
            "Right-click the South Vauxton Central hardline booth -> Exit to Loading Area -> confirm -> in the Loading Area hardline picker select Richland > Mara Northwest (sends 80 ff) -> confirm clean return to Mara Northwest with 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, StartX, StartY, StartZ, out var stand) && !stand.indoors && stand.floorY + 95 == StartY,
            $"Outdoor NAV at {StartX},{StartY},{StartZ}");

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveHardlineTeleportParityAsync(probe, context.OwnedDatabase!);
        }
        return Array.Empty<byte>();
    }
}
