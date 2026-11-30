using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class ProfileSupportParityMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Owner = 110;

    public override string Name => "profile-support-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        X,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,background='{Scenarios.ProfileSeedText}' WHERE charId={Owner};"
        },
        Array.Empty<string>(),
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({X},{Y},{Z}) with seeded background '{Scenarios.ProfileSeedText}'.",
            $"Step 1 (stationary /setbackground immediate load & save): Without moving CSR, type '/setbackground' -> Background Editor opens immediately (81 95) showing '{Scenarios.ProfileSeedText}'. Change it to '{Scenarios.ProfileUpdatedText}' and click Save -> 'Background updated successfully.' (81 97 00 00 00 00). Still standing still, type '/setbackground' again -> immediately opens with '{Scenarios.ProfileUpdatedText}'.",
            "Step 2 (Help / Support window): Click HUD menu -> Help (or Knowledge Base / Petition). Verify KB search for 'reconstruct' returns the local help article (81 b9 -> 81 ba), submit a petition (81 b0 -> 81 b1 + 'Local petition #... saved'), list/cancel it -> 'Local petition #... cancelled.', 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            $"Outdoor NAV at {X},{Y},{Z}");
        Check.Equal(Scenarios.ProfileSeedText, await Scenarios.SavedBackgroundAsync(db, Owner),
            "Seeded background present in DB");

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, probe);
            await Scenarios.ProveProfileSupportParityAsync(probe, db);
        }
        return Array.Empty<byte>();
    }
}
