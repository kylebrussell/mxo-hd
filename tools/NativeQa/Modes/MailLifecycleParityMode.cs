using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class MailLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "mail-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot BETWEEN 0 AND 96;",
            $"INSERT INTO inventory (charId,goid,slot,count,purity) VALUES ({Owner},{Scenarios.MailLifecyclePillGoid},11,1,0);",
            Scenarios.MailLifecycleParcelSql(Owner)
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, 1,000 Info, Health Pill in bag slot 11, inbox parcel '{Scenarios.MailLifecycleParcelSubject}' with 1 Health Pill) facing {Friend} ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks mail with Info/item & attachment claim): Submit {{\"actor\":\"{Friend}\",\"action\":\"mail-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Phone > Email > New, compose to {Friend}, attach 50 Info, click Send -> refused immediately ('You cannot send mail with items or information while trading.', 81 e6 BadData); Info stays 1,000. Open '{Scenarios.MailLifecycleParcelSubject}' in Email inbox and click Take All -> refused ('You cannot take mail attachments while trading.', 81 fd BadData + 81 f3 refresh); pill remains attached.",
            $"Step 2 (cancel trade -> send Info mail & claim parcel cleanly): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"mail-lifecycle\",\"step\":\"cancel-trade\"}}). Send the 50 Info mail to {Friend} -> succeeds (Info 1,000 -> 950). Open '{Scenarios.MailLifecycleParcelSubject}' and click Take All -> Health Pill moves into CSR's bag (5e + 81 fd success), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        Check.Equal(1000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={Owner}"), "CSR starts with 1,000 Info");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={Owner} AND subject='{Scenarios.MailLifecycleParcelSubject}'"),
            "Seeded parcel mail present in CSR inbox");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveMailLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for mail-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
