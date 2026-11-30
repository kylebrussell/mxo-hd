namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task ProveGroupBankLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        // 1. Partner opens a live trade window with owner (50 Info) -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, Crew Deposit (100), Crew Withdraw (50), and Faction Deposit (25) are refused immediately.
        int ledgerBefore = owner.Received("79").Count;
        foreach (string req in new[] { "78 02 64 00 00 00 01", "78 02 32 00 00 00 00", "78 01 19 00 00 00 01" })
        {
            owner.SkipReceived();
            owner.SendRpc(req);
            await owner.WaitForTextAsync("You cannot use the crew or faction bank while trading.");
        }
        Check.Equal(ledgerBefore, owner.Received("79").Count, "No 79 ledger delta emitted while trading");
        Check.Equal(1000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"), "Personal Info stays 1,000 during trade");
        Check.Equal(200L, await db.LongAsync($"SELECT money FROM crews WHERE id={QaCrewBankId}"), "Crew bank stays 200 during trade");
        Check.Equal(500L, await db.LongAsync($"SELECT money FROM factions WHERE id={QaFactionBankId}"), "Faction bank stays 500 during trade");

        // 3. Cancel the trade -> both receive 81 87 StatusCancelled.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        // 4. After trade ends, Crew Deposit 100 -> 79 02 deposit + Info 900 + Crew 300.
        owner.SkipReceived();
        owner.SendRpc("78 02 64 00 00 00 01");
        await owner.WaitForRpcAsync($"79 02 64 00 00 00 {Le(owner.CharId)} 01");
        await owner.WaitForRpcAsync($"80 e4 {Le(900u)}");
        Check.Equal(900L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"), "Personal Info 1,000 -> 900");
        Check.Equal(300L, await db.LongAsync($"SELECT money FROM crews WHERE id={QaCrewBankId}"), "Crew bank 200 -> 300");

        // 5. Crew Withdraw 50 -> 79 02 withdraw + Info 950 + Crew 250.
        owner.SkipReceived();
        owner.SendRpc("78 02 32 00 00 00 00");
        await owner.WaitForRpcAsync($"79 02 32 00 00 00 {Le(owner.CharId)} 00");
        await owner.WaitForRpcAsync($"80 e4 {Le(950u)}");
        Check.Equal(950L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"), "Personal Info 900 -> 950");
        Check.Equal(250L, await db.LongAsync($"SELECT money FROM crews WHERE id={QaCrewBankId}"), "Crew bank 300 -> 250");

        Check.Equal(0, owner.World.Problems.Count, "Owner group bank lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner group bank lifecycle framing clean");
    }

    private static async Task GroupBankLifecycleParity(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync(GroupBankLedgersSql("'BankTradeOwner'"));
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("BankTradeOwner")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Info = 1000,
            CrewId = QaCrewBankId,
            FactionId = QaFactionBankId
        });
        await db.ExecuteAsync(GroupBankMembersSql(owner.CharId));
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveGroupBankLifecycleParityAsync(owner, partner, db);
    }
}
