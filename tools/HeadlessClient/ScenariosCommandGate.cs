using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>The production command gate (MXO_COMMAND_GATE=strict, MXO_DEV_COMMANDS=0) on a test database.</summary>
    public static IReadOnlyDictionary<string, string> CommandGateStrict => new Dictionary<string, string>
    {
        ["MXO_COMMAND_GATE"] = "strict", ["MXO_DEV_COMMANDS"] = "0", ["MXO_GM_CHARACTER_IDS"] = "",
        ["MXO_MOBS"] = "test", ["MXO_MOB_WANDER"] = "0", ["MXO_AGGRO"] = "0",
    };

    private static bool Saw(HeadlessPlayer player, string text)
    {
        byte[] needle = Encoding.Latin1.GetBytes(text);
        return player.World.RpcSnapshot().Any(r => BytePattern.IndexOf(r.Bytes, needle, 0) >= 0);
    }

    /// <summary>
    /// docs/GM-COMMANDS.md: with the production gate, a level-0 player's ?gotopos, ?rep, ?org, ?message, ?spawnobject and
    /// ?save are refused and change nothing (position, reputation, organization, nobody else hears a broadcast); a level-2
    /// game master teleports and sets reputation but can't broadcast; a level-3 admin's ?message reaches every player.
    /// </summary>
    private static async Task CommandGateLevels(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("GatePlayer") { X = 17000, Y = 495, Z = 2300, Organization = 1 });
        var gm = await context.AddPlayerAsync(new CharacterSeed("GateGm") { X = 17100, Y = 495, Z = 2300, Organization = 1 });
        var admin = await context.AddPlayerAsync(new CharacterSeed("GateAdmin") { X = 17200, Y = 495, Z = 2300, Organization = 1 });
        await context.Database.ExecuteAsync($"UPDATE users SET gm_level=2 WHERE userId={gm.CharId}; UPDATE users SET gm_level=3 WHERE userId={admin.CharId};");
        await player.EnterWorldAsync();
        await gm.EnterWorldAsync();
        await admin.EnterWorldAsync();
        long repBefore = await context.Database.LongAsync($"SELECT repZion FROM characters WHERE charId={player.CharId}");

        // 1. A plain player: every privileged command is refused by name, and nothing else happens.
        foreach ((string line, string command) in new[]
                 {
                     ("?gotopos 100 200 300", "?gotopos"), ("?rep zion 1234", "?rep"), ("?org 3", "?org"),
                     ("?message GateBroadcastOne", "?message"), ("?spawnobject 548", "?spawnobject"), ("?save", "?save"),
                     ("?fix 2000000000", "?fix"), ("?mob", "?mob"),
                 })
        {
            player.SkipReceived();
            player.SendChat(line);
            await player.WaitForTextAsync("You can't use " + command + ".", TimeSpan.FromSeconds(10));
        }
        await Task.Delay(1000);
        Check.That(!Saw(player, "Teleported!"), "Player ?gotopos did not teleport");
        Check.That(!Saw(gm, "GateBroadcastOne") && !Saw(admin, "GateBroadcastOne") && !Saw(player, "GateBroadcastOne"),
            "Player ?message reached nobody");
        Check.Equal(repBefore, await context.Database.LongAsync($"SELECT repZion FROM characters WHERE charId={player.CharId}"),
            "Player ?rep left reputation unchanged");
        Check.Equal(1L, await context.Database.LongAsync($"SELECT alignment FROM characters WHERE charId={player.CharId}"),
            "Player ?org left organization unchanged");
        Check.That(!context.Server.FullOutput().Contains("[GM] GatePlayer"), "Refusals are not logged as GM actions");

        // 2. A game master: own-character commands run (and are logged); world-wide ones still need admin.
        gm.SkipReceived();
        gm.SendChat("?gotopos 171 5 23");
        await gm.WaitForTextAsync("Teleported!", TimeSpan.FromSeconds(10));
        gm.SendChat("?rep zion 1234");
        long gmRep = 0;
        for (int i = 0; i < 40 && gmRep != 1234; i++)
        {
            await Task.Delay(250);
            gmRep = await context.Database.LongAsync($"SELECT repZion FROM characters WHERE charId={gm.CharId}");
        }
        Check.Equal(1234L, gmRep, "GM ?rep wrote repZion");
        gm.SkipReceived();
        gm.SendChat("?message GateBroadcastTwo");
        await gm.WaitForTextAsync("You can't use ?message.", TimeSpan.FromSeconds(10));
        await Task.Delay(1000);
        Check.That(!Saw(player, "GateBroadcastTwo"), "GM ?message reached nobody");
        await gm.WaitUntilAsync(() => context.Server.FullOutput().Contains("[GM] GateGm (char " + gm.CharId + ", game master) ran ?gotopos"),
            "GM command is logged with name, character and level", TimeSpan.FromSeconds(5));

        // 3. An admin's broadcast reaches every player.
        admin.SendChat("?message GateBroadcastThree");
        await player.WaitForTextAsync("GateBroadcastThree", TimeSpan.FromSeconds(10));
        await gm.WaitForTextAsync("GateBroadcastThree", TimeSpan.FromSeconds(10));
        Check.Equal(0, player.World.Problems.Count + gm.World.Problems.Count + admin.World.Problems.Count, "Zero protocol problems");
        Console.WriteLine("  command gate: player refused 8 commands; GM teleported and set rep, refused ?message; admin broadcast reached all");
    }
}
