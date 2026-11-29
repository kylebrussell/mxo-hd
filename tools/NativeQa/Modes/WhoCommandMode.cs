using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class WhoCommandMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17220, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend", Other = "QAOther";

    public override string Name => "who-command";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[] { $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};" },
        new[]
        {
            Scenarios.WhoCommandSeedSql(Friend, Other),
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={Z},rotation=192 WHERE handle='{Other}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}), {Friend} ({FriendX},{Y},{Z}), {Other} ({OtherX},{Y},{Z}). No movement or dev commands needed.",
            $"Type /who in chat. Expect 81 52 04 00 01 00 00 -> 81 53 listing CSR_Tester, {Friend} (level {Scenarios.WhoFriendLevel}, faction '{Scenarios.WhoFactionName}', discipline {Scenarios.WhoFriendDiscipline}), and {Other} (level {Scenarios.WhoOtherLevel}, unaffiliated, discipline {Scenarios.WhoOtherDiscipline}) cleanly with no garbled names.",
            $"Type /who qaf -> expect 81 52 filter 'qaf' -> 81 53 listing only {Friend}. Type /who nosuchhandle -> expect 81 53 05 00 00 00 00 (0 matches)."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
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
            await Scenarios.ProveWhoCommandAsync(probe, Friend, Other);
        }
        return Array.Empty<byte>();
    }
}
