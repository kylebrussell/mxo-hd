using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class GroupBankLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "group-bank-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};",
            Scenarios.GroupBankSeedSql(Owner)
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, 1,000 Info, captain of QA Bank Crew bank 200 & leader of QA Bank Faction bank 500) facing {Friend} ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks crew/faction bank): Submit {{\"actor\":\"{Friend}\",\"action\":\"group-bank-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open the Crew window -> Bank controls, try to Deposit 100 Info -> refused immediately ('You cannot use the crew or faction bank while trading.'); personal Info stays 1,000 and Crew bank stays 200. Try Withdraw 50 -> refused immediately.",
            $"Step 2 (cancel trade -> deposit & withdraw cleanly): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"group-bank-lifecycle\",\"step\":\"cancel-trade\"}}). Deposit 100 to Crew bank -> succeeds (79 02 deposit, Info 1,000 -> 900, Crew bank 200 -> 300). Withdraw 50 -> succeeds (79 02 withdraw, Info 900 -> 950, Crew bank 300 -> 250), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        Check.Equal(1L, await db.LongAsync($"""
            SELECT COUNT(*) FROM characters p
            JOIN crews c ON c.id=p.crewId AND c.id={Scenarios.QaCrewBankId} AND c.money=200
            JOIN factions f ON f.id=p.factionId AND f.id={Scenarios.QaFactionBankId} AND f.money=500
            WHERE p.charId={Owner} AND p.cash=1000
            """), "CSR seeded with 1,000 Info, Crew bank 200, Faction bank 500");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveGroupBankLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for group-bank-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
