using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// Singleton items (docs/ITEM-SINGLETONS.md): the Training Mission Ticket (45877) can be bought once from the ticket
    /// vendor; a second purchase and a dev ?additem are refused with the client's own "You already have one of that
    /// Singleton item." and the bag keeps exactly one.
    /// </summary>
    private static async Task ItemSingletons(ScenarioContext context)
    {
        const uint ticket = 45877;
        var p = (await context.AddPlayersInWorldAsync(new CharacterSeed("SingleTicket")
        {
            X = 17000, Y = 495, Z = 2300, Info = 2000000
        }))[0];
        string Owned = $"SELECT COUNT(*) FROM inventory WHERE charId={p.CharId} AND goid={ticket}";
        Check.That(ItemRules.IsSingleton(ticket), "The Training Mission Ticket is a GOB Singleton");

        p.SendChat("?clientactions vendor 1263536001");
        await p.WaitForRpcAsync("81 0d");
        p.SendRpc($"81 0e {Le(ticket)} 00");
        await p.WaitForRpcAsync("81 0f");
        Check.Equal(1L, await context.Database.LongAsync(Owned), "The first ticket is bought");
        long cash = await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}");

        p.SkipReceived();
        p.SendRpc($"81 0e {Le(ticket)} 00");
        await p.WaitForTextAsync(ItemRules.AlreadyHaveSingleton);
        await p.WaitForRpcAsync("81 10 00 00 00 00 00");
        Check.Equal(1L, await context.Database.LongAsync(Owned), "A second ticket is refused");
        Check.Equal(cash, await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}"), "The refusal costs nothing");

        p.SkipReceived();
        p.SendChat($"?additem {ticket}");
        await p.WaitForTextAsync(ItemRules.AlreadyHaveSingleton);
        Check.Equal(1L, await context.Database.LongAsync(Owned), "?additem cannot add a second ticket");
        Check.Equal(0, p.World.Problems.Count, "Singleton refusals parse cleanly");
        Console.WriteLine("  Training Mission Ticket: one bought, second purchase and ?additem refused, bag holds one");
    }
}
