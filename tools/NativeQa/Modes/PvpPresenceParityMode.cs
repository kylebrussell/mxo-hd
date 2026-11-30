using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class PvpPresenceParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "pvp-presence-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level=10,exp={PlayerProgression.ExperienceForLevel(10)},y={Y},rotation=64,pvpflag=0 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET level=10,exp={PlayerProgression.ExperienceForLevel(10)},x={FriendX},y={Y},z={Z},rotation=192,pvpflag=0 WHERE handle='{Friend}';"
        },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_PVP_SERVER"] = "1",
            ["MXO_PVP_MAX_SAFE_LEVEL"] = "15"
        },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV (PvP server, max safe level 15): CSR (level 10, {CsrX},{Y},{Z}) and {Friend} (level 10, {FriendX},{Y},{Z}) both start unflagged.",
            "Step 1 (/pvp toggle on/off): On CSR type '/pvp' -> expect 'You are now susceptible to PvP.' and PvP flag on. Type '/pvp' again -> expect 'You are no longer susceptible to PvP.'",
            $"Step 2 (duel blocks /pvp and /stuck): Submit {{\"actor\":\"{Friend}\",\"action\":\"pvp-presence\",\"step\":\"challenge-duel\"}} and click Yes on CSR's duel dialog. During the active duel, type '/pvp' -> expect 'You can't change your PvP flag during a fight.' immediately (flag stays off). Type '/stuck' -> expect 'You cannot use /stuck while in combat.' (no Loading Area exit dialog).",
            $"Step 3 (end duel, /afk, /whereami): Submit {{\"actor\":\"{Friend}\",\"action\":\"pvp-presence\",\"step\":\"end-duel\"}} -> duel ends by separation. On CSR type '/afk' ('You are now away.'), '/afk' ('You are no longer away.'), and '/whereami' (coordinates reply immediately), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProvePvpPresenceParityAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "challenge-duel" when actor.Handle == Friend => Scenarios.HelperChallengeDuelForPresenceAsync(actor, "CSR_Tester"),
            "end-duel" when actor.Handle == Friend => Scenarios.HelperEndDuelAndCheckPresenceAsync(actor),
            _ => throw new ArgumentException($"Use {Friend} with challenge-duel or end-duel.")
        };
    }
}
