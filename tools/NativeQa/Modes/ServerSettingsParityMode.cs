using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class ServerSettingsParityMode : NativeQaMode
{
    private const int CsrX = 17000, Y = 495, Z = 2300;
    private const uint Owner = 110;

    public override string Name => "server-settings-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};"
        },
        Array.Empty<string>(),
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_FIXED_BINK_ID"] = "32",
            ["MXO_WORLD_EVENTS"] = Scenarios.ServerSettingsEnvEvents
        },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) with MXO_FIXED_BINK_ID=32 and MXO_WORLD_EVENTS='{Scenarios.ServerSettingsEnvEvents}'.",
            "Log in and enter Mara Central -> confirm clean world entry with 0 CRC / 0 protocol errors and valid retail 3a 05 00 records for PvPServer, PvPMaxSafeLevel, FixedBinkIDOverride (u16=32), WR_RezEvents (SatiSky), EventSlot1_Effect (empty), EventSlot2_Effect (flyman_idle3), weather, and CheckMotdTimestamp.",
            "Look up at the sky in Mara Central -> confirm the SatiSky world event skybox renders cleanly and CSR can move/chat normally."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, CsrX, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            $"Outdoor NAV at {CsrX},{Y},{Z}");

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            Scenarios.VerifyWorldEntryServerSettings(probe);
        }
        return Array.Empty<byte>();
    }
}
