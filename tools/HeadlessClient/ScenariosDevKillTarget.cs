using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// Dev ?killtarget (MXO_DEV_COMMANDS=1): kills a selected hostile NPC (or nearest hostile within 25 m when
    /// nothing is selected) through CombatHandler.ApplyAbilityToNpc so native QA can reach mission-corpse loot
    /// (including 80 e7 + 80 e4 source 0x17), while refusing friendly or already-dead selected targets.
    /// </summary>
    private static async Task DevKillTargetMissionLoot(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("DevKillTarget")
        {
            Level = 50, X = 17000, Y = 495, Z = 2300, Health = 5000, MaxHealth = 5000,
            InnerStrength = 2000, MaxInnerStrength = 2000, Organization = 1, Info = 1000
        });
        await context.Database.ExecuteAsync("CREATE TABLE IF NOT EXISTS char_missions (charId INT UNSIGNED NOT NULL,missionId INT NOT NULL,completions INT NOT NULL DEFAULT 1,PRIMARY KEY(charId,missionId))");
        await context.Database.ExecuteAsync(ZionChainFixture.SeedPrerequisites(p.CharId));
        await p.EnterWorldAsync();

        // Accept Moving Target (2304): Phase 1 has friendly Gary Novak + 2 hostile Machine Programs.
        p.SkipReceived();
        p.SendRpc("80 94 05 00 01");
        await p.WaitForTextAsync("Moving Target");
        await p.WaitForRpcAsync("80 97 05 00");
        p.SendRpc("80 98 06 00 00 00 01 02 00");
        await p.WaitForRpcAsync("80 99");
        p.SendRpc("80 9b 07 00 01");
        await p.WaitForRpcAsync("80 9e 00");

        int viewsStart = p.World.CreationSnapshot().Count;
        await EnterMissionArea(context, p);

        await p.WaitUntilAsync(() =>
            p.World.CreationSnapshot().Skip(viewsStart).Any(v => v.Name == "Gary Novak") &&
            p.World.CreationSnapshot().Skip(viewsStart).Count(v => v.Name == "Machine Program" && v.Attributes.TryGetValue("IsEnemy", out var e) && e[0] != 0) >= 2,
            "Phase 1 friendly and two hostile Machine Programs spawned", TimeSpan.FromSeconds(15));

        var friendly = p.World.CreationSnapshot().Skip(viewsStart).Last(v => v.Name == "Gary Novak");
        var hostiles = p.World.CreationSnapshot().Skip(viewsStart)
            .Where(v => v.Name == "Machine Program" && v.Attributes.TryGetValue("IsEnemy", out var e) && e[0] != 0)
            .TakeLast(2).ToArray();
        var first = hostiles[0];
        var second = hostiles[1];
        // Generated Machines hostiles wear retail's city machine-program looks, not the district-15 ZeroOne robot the
        // stock client neither draws nor targets on a Slums floor.
        Check.That(hostiles.All(v => v.Attributes.TryGetValue("Description", out var look) &&
            Convert.ToHexString(look) is "6801004E" or "3600004E"), "Machine Programs wear a city machine-program look");

        // 1. Selecting a friendly NPC and running ?killtarget must refuse without harming anyone.
        p.SkipReceived();
        p.SendRpc($"81 51 {MissionNpcId(friendly)}");
        p.SendChat("?killtarget");
        await p.WaitForTextAsync("?killtarget refused", TimeSpan.FromSeconds(10));
        Check.Equal(0, p.Received("81 19").Count, "Friendly target refusal opens no loot window");

        // 2. Selecting a living hostile mission mob and running ?killtarget kills it and opens its loot window.
        byte[] firstPos = first.Attributes["Position"];
        await MoveForMissionTest(p, BitConverter.ToDouble(firstPos, 0) + 100, BitConverter.ToDouble(firstPos, 8), BitConverter.ToDouble(firstPos, 16));
        p.SkipReceived();
        p.SendRpc($"81 51 {MissionNpcId(first)}");
        p.SendChat("?killtarget");
        await p.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(10));
        await p.WaitUntilAsync(() => context.Server.DebugLog().Contains("[DEV] ?killtarget killed"),
            "DebugLog records dev killtarget", TimeSpan.FromSeconds(5));

        var window = p.World.RpcSnapshot().Last(r => r.Bytes.Length >= 18 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x19);
        uint info = BitConverter.ToUInt32(window.Bytes, 8);
        Check.That(info > 0, "Killed level-50 mission corpse carries Info");
        long before = await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}");

        // 3. Take All on the mission corpse emits 80 e7 + 80 e4 source 0x17 and updates the wallet.
        p.SendRpc("81 51 00 00 00 00");
        int cursor = p.World.RpcSnapshot().Count;
        p.SendRpc("81 1f");
        await p.WaitForRpcAsync("81 20");
        var after = p.World.RpcSnapshot().Skip(cursor).ToList();
        var delta = after.Single(r => r.Bytes.Length == 14 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe7);
        Check.Equal((long)info, BitConverter.ToInt64(delta.Bytes, 2), "80 e7 credits exact mission corpse Info");
        Check.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(delta.Bytes, 10), "80 e7 source 0x17");
        var total = after.Single(r => r.Bytes.Length == 10 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe4);
        Check.That(after.IndexOf(delta) < after.IndexOf(total), "80 e7 precedes 80 e4");
        Check.Equal((uint)(before + info), BitConverter.ToUInt32(total.Bytes, 2), "80 e4 carries updated total");
        Check.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(total.Bytes, 6), "80 e4 source 0x17");
        Check.Equal(before + info, await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}"),
            "Wallet holds credited mission corpse Info");

        // 4. Re-targeting the dead corpse and running ?killtarget refuses rather than killing the second hostile.
        int lootBeforeRefusal = p.Received("81 19").Count;
        p.SkipReceived();
        p.SendRpc($"81 51 {MissionNpcId(first)}");
        p.SendChat("?killtarget");
        await p.WaitForTextAsync("?killtarget refused", TimeSpan.FromSeconds(10));
        Check.Equal(lootBeforeRefusal, p.Received("81 19").Count, "Dead selected target refusal leaves second hostile alive");

        // 5. Clearing target (self/none) and running ?killtarget falls back to the nearest living hostile within 25 m.
        byte[] secondPos = second.Attributes["Position"];
        await MoveForMissionTest(p, BitConverter.ToDouble(secondPos, 0) + 100, BitConverter.ToDouble(secondPos, 8), BitConverter.ToDouble(secondPos, 16));
        p.SkipReceived();
        p.SendRpc("81 51 00 00 00 00");
        p.SendChat("?killtarget");
        await p.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(10));
        Check.Equal(0, p.World.Problems.Count, "Zero protocol problems during ?killtarget mission loot");
        Console.WriteLine($"  ?killtarget: killed 2 mission hostiles, Take All +{info} Info (source 0x17), total {before + info}");
    }
}
