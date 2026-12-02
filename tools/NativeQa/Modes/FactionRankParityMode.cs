using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class FactionRankParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, FarX = 17120;
    private const int Y = 495, CsrZ = 2300, BackZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string Far = "QAFar";

    public override string Name => "faction-rank-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        CsrZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0,cash=500 WHERE charId={Owner};"
        },
        new[]
        {
            Scenarios.FactionRankParitySeedSql(Owner, "CSR_Tester", Friend, Other, Far),
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192,cash=500 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={BackZ},rotation=0,cash=500 WHERE handle='{Other}';",
            $"UPDATE characters SET x={FarX},y={Y},z={BackZ},rotation=192,cash=500 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR leads Zion faction '{Scenarios.FactionRankFactionName}' (5 crews: Rank 1 '{Scenarios.FactionRankLeadCrewName}' [CSR] & '{Scenarios.FactionRankCoLeadCrewName}' [{Far}]; Rank 2 '{Scenarios.FactionRankCrewCName}' [{Other}], '{Scenarios.FactionRankCrewDName}' [{Friend}], '{Scenarios.FactionRankCrewEName}' [offline {Scenarios.FactionRankOfflineCaptainHandle}]). Counts start at {{Rank 1: 2, Rank 2: 3}} (above 2^(2-1)=2 threshold).",
            $"Step 1 (Stale Promote refused by server pyramid check -> 80 81 0x0d000015): Open People > Faction > More. Right-click '{Scenarios.FactionRankCrewCName}' (Rank 2) > Promote, and LEAVE the Yes/No confirmation box open. Submit {{\"actor\":\"{Far}\",\"action\":\"faction-rank-parity\",\"step\":\"demote-crew-d\"}} and wait for chat 'Faction member {Scenarios.FactionRankCrewDName} is now Rank 3.' (counts are now {{1:2, 2:2, 3:1}}, lowestRank=3). Now click Yes on the open Promote box for '{Scenarios.FactionRankCrewCName}'. Expect stock OK dialog 'Promotion would result in illegal rank configuration.' and '{Scenarios.FactionRankCrewCName}' still at Rank 2. Dismiss OK.",
            $"Step 2 (Stock UI hides Promote/Demote at Rank-2 capacity; lowestRank=3 Promote restores capacity): Right-click '{Scenarios.FactionRankCrewCName}' (Rank 2) -> confirm Promote and Demote are hidden (only Remove shown); dismiss menu. Right-click '{Scenarios.FactionRankCrewDName}' (Rank 3) -> confirm Promote is shown (Demote hidden) -> click Promote > Yes -> expect 'Faction member {Scenarios.FactionRankCrewDName} is now Rank 2.' ({{1:2, 2:3}}).",
            $"Step 3 (Stale Demote refused by server pyramid check -> 80 81 0x0d000015): Right-click '{Scenarios.FactionRankCrewCName}' (Rank 2) > Demote, and LEAVE the Yes/No confirmation box open. Submit {{\"actor\":\"{Far}\",\"action\":\"faction-rank-parity\",\"step\":\"demote-crew-d\"}} and wait for 'Faction member {Scenarios.FactionRankCrewDName} is now Rank 3.' ({{1:2, 2:2, 3:1}}). Now click Yes on the open Demote box for '{Scenarios.FactionRankCrewCName}'. Expect stock OK dialog 'Promotion would result in illegal rank configuration.' and '{Scenarios.FactionRankCrewCName}' still at Rank 2. Dismiss OK.",
            $"Step 4 (Legal Promote to Rank 1 + Relog persistence): Right-click '{Scenarios.FactionRankCrewDName}' (Rank 3) > Promote > Yes -> expect 'Faction member {Scenarios.FactionRankCrewDName} is now Rank 2.' ({{1:2, 2:3}}). Right-click '{Scenarios.FactionRankCrewCName}' (Rank 2) > Promote > Yes -> expect 'Faction member {Scenarios.FactionRankCrewCName} is now Rank 1.' ({{1:3, 2:2}}). Relog CSR -> open People > Faction > More -> confirm Rank 1 has '{Scenarios.FactionRankLeadCrewName}', '{Scenarios.FactionRankCoLeadCrewName}', '{Scenarios.FactionRankCrewCName}' and Rank 2 has '{Scenarios.FactionRankCrewDName}', '{Scenarios.FactionRankCrewEName}'. 0 CRC drops."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, CsrZ), (FriendX, CsrZ), (OtherX, BackZ), (FarX, BackZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var other = await HeadlessPlayer.LoginAsync(context.Address, Other, Other);
        context.Helpers.Add(Other, other);
        await other.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, other);

        var far = await HeadlessPlayer.LoginAsync(context.Address, Far, Far);
        context.Helpers.Add(Far, far);
        await far.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, far);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveFactionRankParityAsync(probe, friend, other, far, context.OwnedDatabase!, resetAfter: true);
        }

        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "demote-crew-d":
                return await Scenarios.HelperDemoteCrewDAsync(helpers[Far]);

            default:
                throw new ArgumentException("Use step demote-crew-d.");
        }
    }
}
