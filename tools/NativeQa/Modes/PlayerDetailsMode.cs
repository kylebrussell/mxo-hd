using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class PlayerDetailsMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17220, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend", Other = "QAOther";

    public override string Name => "player-details";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[] { $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};" },
        new[]
        {
            Scenarios.PlayerDetailsSeedSql(Friend, Other),
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={Z},rotation=192 WHERE handle='{Other}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}), {Friend} ({FriendX},{Y},{Z}), {Other} ({OtherX},{Y},{Z}). No movement or dev commands needed.",
            $"Target {Friend} (/target {Friend} or click), open {Friend}'s radial > Info. Expect 81 92 -> 81 93 (TraitID 308, Zion, Conquest 42) + 81 98. Confirm Full Name 'Ada Vance', Crew '{Scenarios.PlayerDetailsShortCrew}', Faction '{Scenarios.PlayerDetailsLongFaction}' (not truncated/garbled), and background '{Scenarios.PlayerDetailsFriendBio}'.",
            $"Target {Other} (/target {Other} or click), open {Other}'s radial > Info. Expect 81 92 -> 81 93 (TraitID 304, Machine, Conquest 7) + 81 98. Confirm Full Name 'Cole Mercer', Crew '{Scenarios.PlayerDetailsLongCrew}', Faction '{Scenarios.PlayerDetailsShortFaction}', a different Trait than {Friend}, and background '{Scenarios.PlayerDetailsOtherBio}'."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX, OtherX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();

        var other = await HeadlessPlayer.LoginAsync(context.Address, Other, Other);
        context.Helpers.Add(Other, other);
        await other.EnterWorldAsync();

        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, other);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await probe.WaitForViewNamedAsync(Friend);
            await probe.WaitForViewNamedAsync(Other);
            await Scenarios.ProvePlayerDetailsAsync(probe, friend.CharId, Friend, other.CharId, Other);
        }
        return Array.Empty<byte>();
    }
}
