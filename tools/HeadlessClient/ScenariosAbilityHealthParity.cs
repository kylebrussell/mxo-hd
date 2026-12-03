using System.Buffers.Binary;
using System.Text.RegularExpressions;
using MxoHd.PacketResearch;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static async Task AbilityHealthParity(ScenarioContext context)
    {
        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("HealthCaster")
            {
                Level = 50, Experience = (int)hds.PlayerProgression.ExperienceForLevel(50), Organization = 1,
                OwnedLoadedAbilities = new ushort[] { 2, 17, 38, 40, 45, 52, 57, 58, 60, 67, 75, 77, 95, 97,
                    98, 169, 327, 398, 399, 401, 404, 461, 466, 1006 }.Select(id => (id, (ushort)50)).ToArray()
            },
            new CharacterSeed("HealthAlly") { X = 17120, Level = 50, Health = 100, MaxHealth = 1000, Organization = 1 },
            new CharacterSeed("DotTarget") { X = 17220, Level = 50, Health = 5000, MaxHealth = 5000, Organization = 2 });
        var caster = players[0]; var ally = players[1]; var enemy = players[2];
        var allyView = await caster.WaitForViewNamedAsync(ally.Handle);
        var enemyView = await caster.WaitForViewNamedAsync(enemy.Handle);

        // Luizoe old sniffer 115308 and native CSR 455f0446826c:27053. Only the current view/spawn pair is substituted.
        caster.SendRpc(HealthCast("80 b9 4d 00 06 00 3b 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 08 6b 00 00 00 00 00", allyView));
        var castBar = await caster.WaitForRpcAsync("80 ac 4d 00");
        Check.Equal(2f, BitConverter.ToSingle(castBar.Bytes, castBar.Bytes.Length - 4), "Repair RSI cast duration");
        await caster.WaitForRpcAsync("80 bd 01 4d 00 04 00 00 80 40 01");
        await caster.WaitForRpcAsync("80 bd 01 ae 02 00 00 00 80 40 01");
        await ally.WaitUntilAsync(() => context.Server.DebugLog().Contains("Heal 77 -> HealthAlly for 9"),
            "Repair RSI lands on the wounded ally for 9", TimeSpan.FromSeconds(10));
        var healed = Regex.Match(context.Server.DebugLog(), @"\[ABILITY\] Healed (\d+) -> (\d+)");
        Check.That(healed.Success && int.Parse(healed.Groups[2].Value) - int.Parse(healed.Groups[1].Value) == 9,
            "Repair RSI changes the ally's actual HP by 9 with no healing influence");
        await ally.WaitForViewUpdateAsync(2, "02 80 80 80 40 " + Le(ushort.Parse(healed.Groups[2].Value)));

        caster.SendRpc(HealthCast("80 b9 a9 00 11 00 02 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 08 6b 00 00 00 00 00", allyView));
        await ally.WaitForRpcAsync(ModPattern(169, 1157) + " 00 00 70 41");
        Check.Equal(0, Regex.Matches(context.Server.DebugLog(), @"169 heals HealthAlly").Count,
            "Emergency Repairs has no initial healing tick");

        // Enemy and caster opt in to the normal PvP admission gate. The fixture controls the landing contest only.
        foreach (var player in new[] { caster, enemy })
        {
            player.SendChat("?pvpflag on");
            await player.WaitForViewUpdateAsync(2, OwnPvpFlagOn);
        }
        // Retained ordinary Hacker Style action from the starter viral sight fixture.
        caster.SendRpc("80b9ee030000000000000000000000000000000000000000000000000000000090c97941086b0000000000");
        // Retail actions_combat line 16215, cast on a selected target.
        caster.SendRpc(HealthCast("80 b9 d2 01 0a 00 a1 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 08 6b 00 00 00 00 00", enemyView));
        var applied = await enemy.WaitForRpcAsync(ModPattern(466, 1157) + " 00 00 70 41", TimeSpan.FromSeconds(10));
        int total = BinaryPrimitives.ReadInt32LittleEndian(applied.Bytes.AsSpan(13));
        // Level-50 Hacker Style adds 27 and loaded Transmit Virus (95) adds 15.
        Check.That(total is >= 602 and <= 630, $"Plague Zone captured total scaled by +42% viral influence, actual {total}");
        await ally.WaitForRpcAsync(ModPattern(169, 1157, true), TimeSpan.FromSeconds(20));
        await enemy.WaitForRpcAsync(ModPattern(466, 1157, true), TimeSpan.FromSeconds(20));
        MatchCollection hot = Regex.Matches(context.Server.DebugLog(), @"169 heals HealthAlly for (\d+)");
        Check.Equal(5, hot.Count, "Emergency Repairs ticks five times before expiry");
        Check.That(hot.Cast<Match>().All(tick => tick.Groups[1].Value == "2"), "Emergency Repairs requests 2 HP per tick");
        var dot = enemy.Received("81 67 ?? ?? ?? ?? f9 00 00 7c 00 00 10 00 00 00 48 07 80");
        Check.Equal(5, dot.Count, "Plague Zone ticks five times before expiry");
        int raw = (int)(total / 15.0 * 2.5 + 0.5);
        foreach (var tick in dot)
        {
            int offset = BinaryPrimitives.ReadUInt16LittleEndian(tick.Bytes.AsSpan(19));
            Check.Equal((ushort)2, BinaryPrimitives.ReadUInt16LittleEndian(tick.Bytes.AsSpan(offset)), "DOT line carries damage and resistance");
            int damage = BinaryPrimitives.ReadInt32LittleEndian(tick.Bytes.AsSpan(offset + 2));
            int resisted = BinaryPrimitives.ReadInt32LittleEndian(tick.Bytes.AsSpan(offset + 6));
            Check.Equal(raw, damage + resisted, "Plague Zone tick recomputes from the applied total and stored interval");
        }
        Check.Equal(0, players.Sum(player => player.World.Problems.Count), "Health parity wire parsing");
        Console.WriteLine($"Repair RSI +9 HP; Emergency Repairs five +2 HP ticks; Plague Zone five raw {raw}-damage ticks (applied total {total}).");
    }

    private static async Task AbilityBuffLines(ScenarioContext context)
    {
        ushort[] baseAbilities = { 2, 17, 12, 1099, 1100, 314, 322 };
        var loaded = new HashSet<ushort>(baseAbilities);
        foreach (ushort id in baseAbilities)
            foreach (ushort req in hds.AbilityPrerequisites.Current.Closure(id).Keys)
                loaded.Add(req);
        var abilityPairs = loaded.Select(id => (id, (ushort)50)).ToArray();

        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("BuffCaster")
            {
                Level = 50, Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 500, MaxHealth = 500, InnerStrength = 1000, MaxInnerStrength = 1000, Organization = 1,
                OwnedLoadedAbilities = abilityPairs
            },
            new CharacterSeed("BuffAlly")
            {
                X = 17120, Level = 50, Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 500, MaxHealth = 500, InnerStrength = 1000, MaxInnerStrength = 1000, Organization = 1,
                OwnedLoadedAbilities = abilityPairs
            });
        var caster = players[0];
        var ally = players[1];
        var allyView = await caster.WaitForViewNamedAsync(ally.Handle);

        static byte[] BuffCast(ushort ability, ViewCreation? target)
        {
            byte[] req = WireFormat.FromHex("80 b9 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 08 6b 00 00 00 00 00");
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(2), ability);
            if (target != null)
            {
                BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(4), target.ViewId);
                req[6] = target.SpawnId;
            }
            return req;
        }

        static async Task<RpcRecord> WaitForRpcSinceAsync(HeadlessPlayer player, int cursor, string pattern, TimeSpan? timeout = null)
        {
            var matcher = BytePattern.Parse(pattern);
            RpcRecord? match = null;
            await player.WaitUntilAsync(() =>
            {
                match = player.World.RpcSnapshot().Skip(cursor).FirstOrDefault(r => matcher.Occurs(r.Bytes));
                return match != null;
            }, $"RPC matching {pattern}", timeout ?? HeadlessPlayer.DefaultTimeout);
            return match!;
        }

        // 1. Hyper-Speed (12) activation + refresh (after the duplicate-use debounce window)
        int cAt = caster.World.RpcSnapshot().Count;
        caster.SendRpc(BuffCast(12, null));
        await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? e6 00 00 7c 01 0c 00 00 00 00 00 00 00 ?? ?? 00 08");
        await Task.Delay(1200);

        cAt = caster.World.RpcSnapshot().Count;
        caster.SendRpc(BuffCast(12, null));
        await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? 4f 01 00 7a 01 0c 00 00 00 00 00 00 00 ?? ?? 00 00");
        await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? e6 00 00 7c 01 0c 00 00 00 00 00 00 00 ?? ?? 00 08");
        var hsSnap = caster.World.RpcSnapshot().Skip(cAt).ToList();
        int idxRefresh = hsSnap.FindIndex(r => BytePattern.Parse("81 67 17 00 ?? ?? 4f 01 00 7a 01 0c 00 00 00").Occurs(r.Bytes));
        int idxOff = hsSnap.FindIndex(r => BytePattern.Parse("80 bc ?? ?? ?? ?? 00 0c 00 00 00 ?? ?? ?? ?? ?? ?? 01").Occurs(r.Bytes));
        int idxAct = hsSnap.FindIndex(r => BytePattern.Parse("81 67 17 00 ?? ?? e6 00 00 7c 01 0c 00 00 00").Occurs(r.Bytes));
        Check.That(idxRefresh >= 0 && idxRefresh < idxOff && idxOff < idxAct,
            $"Hyper-Speed refresh order must be 0x7a00014f ({idxRefresh}) < off=1 ({idxOff}) < 0x7c0000e6 ({idxAct})");

        // 2. Hyper-Block (1099) activation, then Hyper-Deflect (1100) replacement
        cAt = caster.World.RpcSnapshot().Count;
        caster.SendRpc(BuffCast(1099, null));
        await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? 35 02 00 7c 01 4b 04 00 00 00 00 00 00 ?? ?? 00 08");

        cAt = caster.World.RpcSnapshot().Count;
        caster.SendRpc(BuffCast(1100, null));
        var swapRefresh = await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? 4f 01 00 7a 01 4c 04 00 00 00 00 00 00 ?? ?? 00 00");
        Check.Equal(0xc6002496u, BinaryPrimitives.ReadUInt32LittleEndian(swapRefresh.Bytes.AsSpan(swapRefresh.Bytes.Length - 4)),
            "Hyper-Deflect replacing Hyper-Block names Hyper-Block InfoID 0xc6002496");
        await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? 35 02 00 7c 01 4c 04 00 00 00 00 00 00 ?? ?? 00 08");

        // 3. Upgrade Attacks (314) activation (0xc6000029, [108, 0]) and silent expiry
        cAt = caster.World.RpcSnapshot().Count;
        caster.SendRpc(BuffCast(314, null));
        var uaLine = await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? 29 00 00 c6 01 3a 01 00 00 00 00 00 00 ?? ?? 00 08", TimeSpan.FromSeconds(10));
        Check.Equal(108, BinaryPrimitives.ReadInt32LittleEndian(uaLine.Bytes.AsSpan(uaLine.Bytes.Length - 8)),
            "Level-50 Upgrade Attacks line carries [108, 0]");
        int uaExpAt = caster.World.RpcSnapshot().Count;
        await WaitForRpcSinceAsync(caster, uaExpAt, ModPattern(314, 342, true), TimeSpan.FromSeconds(26));
        Check.That(!caster.World.RpcSnapshot().Skip(uaExpAt).Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x67),
            "Upgrade Attacks expiry sends no 81 67 StringTerm line");

        // 4. Bolster Health 2.0 (322) on ally: caster gets 0x7c000026, ally gets 0x7c000027; second cast adds 0x7a000150 on ally
        cAt = caster.World.RpcSnapshot().Count;
        int aAt = ally.World.RpcSnapshot().Count;
        caster.SendRpc(BuffCast(322, allyView));
        await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? 26 00 00 7c 01 42 01 00 00 00 00 00 00 ?? ?? 00 08", TimeSpan.FromSeconds(10));
        await WaitForRpcSinceAsync(ally, aAt, "81 67 17 00 ?? ?? 27 00 00 7c 00 42 01 00 00 00 00 00 00 ?? ?? 00 08", TimeSpan.FromSeconds(10));
        await WaitForRpcSinceAsync(caster, cAt, "80 bd 01 42 01 04 00 00 00 41 00", TimeSpan.FromSeconds(15));

        cAt = caster.World.RpcSnapshot().Count;
        aAt = ally.World.RpcSnapshot().Count;
        caster.SendRpc(BuffCast(322, allyView));
        var allyRefresh = await WaitForRpcSinceAsync(ally, aAt, "81 67 17 00 ?? ?? 50 01 00 7a 00 42 01 00 00 00 00 00 00 ?? ?? 00 00", TimeSpan.FromSeconds(10));
        Check.Equal(0x7c000229u, BinaryPrimitives.ReadUInt32LittleEndian(allyRefresh.Bytes.AsSpan(allyRefresh.Bytes.Length - 4)),
            "Refreshing Bolster Health 2.0 on ally names Bolster Health 2.0 InfoID 0x7c000229");
        await WaitForRpcSinceAsync(caster, cAt, "81 67 17 00 ?? ?? 26 00 00 7c 01 42 01 00 00 00 00 00 00 ?? ?? 00 08", TimeSpan.FromSeconds(10));
        await WaitForRpcSinceAsync(ally, aAt, "81 67 17 00 ?? ?? 27 00 00 7c 00 42 01 00 00 00 00 00 00 ?? ?? 00 08", TimeSpan.FromSeconds(10));

        Check.Equal(0, players.Sum(p => p.World.Problems.Count), "Buff-lines wire parsing");
        Console.WriteLine("ability-buff-lines PASS: Hyper-Speed activate/refresh, Hyper-Block->Hyper-Deflect swap, Upgrade Attacks activate+silent expiry, Bolster Health 2.0 ally activate/refresh.");
    }

    /// <summary>Stock 81 67 heal combat-log lines: self at full HP (7c00000c), other-player direct heal (7c00001c/7c00001d),
    /// wounded HOT ticks (7c00001c/7c00001d), and full-HP HOT silence (tempmods.py:983).</summary>
    private static async Task AbilityHealLines(ScenarioContext context)
    {
        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("HealLineCaster")
            {
                Level = 50, Experience = (int)hds.PlayerProgression.ExperienceForLevel(50), Organization = 1,
                Health = 500, MaxHealth = 500, InnerStrength = 1000, MaxInnerStrength = 1000,
                OwnedLoadedAbilities = new ushort[] { 2, 17, 45, 52, 77, 169, 1006 }.Select(id => (id, (ushort)50)).ToArray()
            },
            new CharacterSeed("HealLineAlly")
            {
                X = 17120, Level = 50, Health = 100, MaxHealth = 1000, Organization = 1
            });
        var caster = players[0];
        var ally = players[1];
        var allyView = await caster.WaitForViewNamedAsync(ally.Handle);

        // 1. Self-heal at full HP still sends 0x7c00000c with [9, 0] (retail Repair RSI 1.0 capture).
        Cast(caster, 77, 2);
        var selfLine = await caster.WaitForRpcAsync("81 67 17 00 ?? ?? 0c 00 00 7c 01 00 10 00 00 00 34 01 80", TimeSpan.FromSeconds(10));
        CheckHealValues(selfLine.Bytes, 9, "Repair RSI 1.0 self-heal line");
        Check.Equal(0, ally.Received("81 67 ?? ?? ?? ?? 1d 00 00 7c").Count, "Self-heal sends no target line to ally");
        await caster.WaitForRpcAsync("80 bd 01 4d 00 04 00 00 80 40 00", TimeSpan.FromSeconds(10));

        // 2. Direct heal on wounded ally sends 0x7c00001c to caster and 0x7c00001d to ally.
        int casterAt = caster.World.RpcSnapshot().Count;
        int allyAt = ally.World.RpcSnapshot().Count;
        Cast(caster, 77, allyView.ViewId);
        var casterLine = await WaitForRpcSinceAsync(caster, casterAt, "81 67 17 00 ?? ?? 1c 00 00 7c 01 00 10 00 00 00 34 01 80", TimeSpan.FromSeconds(10));
        var targetLine = await WaitForRpcSinceAsync(ally, allyAt, "81 67 17 00 ?? ?? 1d 00 00 7c 00 00 10 00 00 00 34 01 80", TimeSpan.FromSeconds(10));
        CheckHealValues(casterLine.Bytes, 9, "Repair RSI 1.0 caster line on ally");
        CheckHealValues(targetLine.Bytes, 9, "Repair RSI 1.0 target line on ally");
        await caster.WaitForRpcAsync("80 bd 01 4d 00 04 00 00 80 40 00", TimeSpan.FromSeconds(10));

        // 3. Emergency Repairs 1.0 (169) on wounded ally emits 0x7c00001c / 0x7c00001d on ticks (0x8002a400).
        casterAt = caster.World.RpcSnapshot().Count;
        allyAt = ally.World.RpcSnapshot().Count;
        Cast(caster, 169, allyView.ViewId);
        var hotCaster = await WaitForRpcSinceAsync(caster, casterAt, "81 67 17 00 ?? ?? 1c 00 00 7c 01 00 10 00 00 00 a4 02 80", TimeSpan.FromSeconds(12));
        var hotTarget = await WaitForRpcSinceAsync(ally, allyAt, "81 67 17 00 ?? ?? 1d 00 00 7c 00 00 10 00 00 00 a4 02 80", TimeSpan.FromSeconds(12));
        CheckHealValues(hotCaster.Bytes, 2, "Emergency Repairs 1.0 HOT caster tick line");
        CheckHealValues(hotTarget.Bytes, 2, "Emergency Repairs 1.0 HOT target tick line");

        // 4. Emergency Repairs 1.0 on full-HP self emits no HOT tick line (tempmods.py:983 health < max_health).
        await WaitForRpcSinceAsync(caster, casterAt, "80 bd 01 a9 00 04 00 00 50 41 00", TimeSpan.FromSeconds(20));
        casterAt = caster.World.RpcSnapshot().Count;
        Cast(caster, 169, 2);
        await WaitForRpcSinceAsync(caster, casterAt, ModPattern(169, 1157), TimeSpan.FromSeconds(10));
        await Task.Delay(3200);
        var fullHpHot = BytePattern.Parse("81 67 17 00 ?? ?? 0c 00 00 7c 01 00 10 00 00 00 a4 02 80");
        Check.Equal(0, caster.World.RpcSnapshot().Skip(casterAt).Count(r => fullHpHot.IsMatch(r.Bytes)),
            "Full-HP HOT emits no 81 67 tick line");
        Check.Equal(0, players.Sum(player => player.World.Problems.Count), "Heal lines protocol");

        static void CheckHealValues(byte[] bytes, int expected, string label)
        {
            Check.Equal((byte)0x07, bytes[22], $"{label} type byte 07");
            int offset = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(19));
            Check.Equal((ushort)2, BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(offset)), $"{label} carries [amount, 0]");
            Check.Equal(expected, BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(offset + 2)), $"{label} amount");
            Check.Equal(0, BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(offset + 6)), $"{label} second value is zero");
        }

        static async Task<RpcRecord> WaitForRpcSinceAsync(HeadlessPlayer player, int cursor, string patternHex, TimeSpan timeout)
        {
            var pattern = BytePattern.Parse(patternHex);
            RpcRecord? match = null;
            await player.WaitUntilAsync(() =>
            {
                match = player.World.RpcSnapshot().Skip(cursor).FirstOrDefault(r => pattern.IsMatch(r.Bytes));
                return match != null;
            }, $"RPC {patternHex}", timeout);
            return match!;
        }
    }

    // PR290 native CSR 54d32748b0ba:8305-8306, including the uninitialised byte the client happened to send.
    public static byte[] NativeRejuvenateConsent() => WireFormat.FromHex(
        "81 88 a0 01 00 00 00 00 00 00 00 ca 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 " +
        "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00");

    private static byte[] HealthCast(string capture, ViewCreation target)
    {
        byte[] request = WireFormat.FromHex(capture);
        Check.Equal(43, request.Length, "Captured 80 b9 request length");
        BinaryPrimitives.WriteUInt16LittleEndian(request.AsSpan(4), target.ViewId);
        request[6] = target.SpawnId;
        return request;
    }

    private static async Task<RpcRecord> WaitFor8167SinceAsync(HeadlessPlayer player, int since, uint stringId,
        byte flag, ushort ability, int expectedValue, string description)
    {
        RpcRecord? match = null;
        await player.WaitUntilAsync(() =>
        {
            match = player.World.RpcSnapshot().Skip(since).FirstOrDefault(r =>
            {
                if (r.Bytes.Length < 25 || r.Bytes[0] != 0x81 || r.Bytes[1] != 0x67) return false;
                if (BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(6)) != stringId) return false;
                if (r.Bytes[10] != flag) return false;
                if (BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(11)) != ability) return false;
                if (r.Bytes[22] != 0x08) return false;
                ushort valOff = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(19));
                if (valOff + 10 > r.Bytes.Length) return false;
                if (BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(valOff)) != 2) return false;
                return BinaryPrimitives.ReadInt32LittleEndian(r.Bytes.AsSpan(valOff + 2)) == expectedValue &&
                       BinaryPrimitives.ReadInt32LittleEndian(r.Bytes.AsSpan(valOff + 6)) == 0;
            });
            return match != null;
        }, description, TimeSpan.FromSeconds(15));
        return match!;
    }

    private static async Task AbilityHostileLines(ScenarioContext context)
    {
        var closure = new HashSet<ushort> { 2, 17 };
        foreach (ushort target in new ushort[] { 1006, 86, 66, 1112, 141 })
        {
            closure.Add(target);
            foreach (ushort req in hds.AbilityPrerequisites.Current.Closure(target).Keys)
                closure.Add(req);
        }
        var loaded = closure.Order().Select(id => (id, (ushort)50)).ToArray();

        static byte[] CastAt(ushort ability, ViewCreation target)
        {
            byte[] req = WireFormat.FromHex(
                "80 b9 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 08 6b 00 00 00 00 00");
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(2), ability);
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(4), target.ViewId);
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(6), target.SpawnId);
            return req;
        }

        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("DebuffCaster")
            {
                X = 17000, Y = 495, Z = 6400, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 1, OwnedLoadedAbilities = loaded
            },
            new CharacterSeed("DebuffVictim")
            {
                X = 17200, Y = 495, Z = 6400, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 2, OwnedLoadedAbilities = loaded
            });
        var caster = players[0];
        var victim = players[1];
        var victimView = await caster.WaitForViewNamedAsync(victim.Handle);

        foreach (var p in players)
        {
            p.SendChat("?pvpflag on");
            await p.WaitForViewUpdateAsync(2, OwnPvpFlagOn);
        }

        // 1) Slow 1.0 (86): Hacker Style -> 0x7c000196 caster / 0x7c000198 target with [-50, 0]
        caster.SendRpc("80 b9 ee 03 00 00");
        await caster.WaitForRpcAsync(ModPattern(1006, 342));
        int casterAt = caster.World.RpcSnapshot().Count;
        int victimAt = victim.World.RpcSnapshot().Count;
        caster.SendRpc(CastAt(86, victimView));
        await WaitFor8167SinceAsync(caster, casterAt, 0x7c000196, 1, 86, -50, "Slow 1.0 caster line [-50, 0]");
        await WaitFor8167SinceAsync(victim, victimAt, 0x7c000198, 0, 86, -50, "Slow 1.0 target line [-50, 0]");

        // 2) Overload 1.0 (66): 0xc6000013 caster / 0xc6000014 target with [-10, 0]
        casterAt = caster.World.RpcSnapshot().Count;
        victimAt = victim.World.RpcSnapshot().Count;
        caster.SendRpc(CastAt(66, victimView));
        await WaitFor8167SinceAsync(caster, casterAt, 0xc6000013, 1, 66, -10, "Overload 1.0 caster line [-10, 0]");
        await WaitFor8167SinceAsync(victim, victimAt, 0xc6000014, 0, 66, -10, "Overload 1.0 target line [-10, 0]");

        // 3) Neuro-Dart (141, TempMods.Retail): Spy Style -> 0x7a00003a caster / 0x7a000039 target with [-57, 0]
        caster.SendRpc("80 b9 58 04 00 00");
        await caster.WaitForRpcAsync(ModPattern(1112, 522));
        casterAt = caster.World.RpcSnapshot().Count;
        victimAt = victim.World.RpcSnapshot().Count;
        caster.SendRpc(CastAt(141, victimView));
        await WaitFor8167SinceAsync(caster, casterAt, 0x7a00003a, 1, 141, -57, "Neuro-Dart caster line [-57, 0]");
        await WaitFor8167SinceAsync(victim, victimAt, 0x7a000039, 0, 141, -57, "Neuro-Dart target line [-57, 0]");

        Check.Equal(0, players.Sum(p => p.World.Problems.Count), "Hostile lines wire parsing");
        Console.WriteLine("Slow 1.0 (-50), Overload 1.0 (-10), and Neuro-Dart (-57) paired 81 67 lines verified.");
    }

    private static async Task AbilityOutOfCombatBuffs(ScenarioContext context)
    {
        var closure = new HashSet<ushort> { 2, 17, 12, 143, 154, 1060, 1061 };
        foreach (ushort id in closure.ToArray())
            foreach (ushort req in hds.AbilityPrerequisites.Current.Closure(id).Keys)
                closure.Add(req);
        var loaded = closure.Order().Select(id => (id, (ushort)50)).ToArray();

        var (player, opponent, oppView, _) = await TwoNearby(context,
            new CharacterSeed("OocBuffTester")
            {
                Level = 50, Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 1, OwnedLoadedAbilities = loaded
            },
            new CharacterSeed("OocBuffSpar")
            {
                X = 17120, Level = 50, Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 2
            });
        opponent.SendChat("?pvpflag on");
        await opponent.WaitForViewUpdateAsync(2, OwnPvpFlagOn);
        await player.WaitForViewUpdateAsync(oppView.ViewId, OtherPvpFlagOn);

        static byte[] SelfCast(ushort ability)
        {
            byte[] req = WireFormat.FromHex(
                "80 b9 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 08 6b 00 00 00 00 00");
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(2), ability);
            return req;
        }

        // 1) Out of combat: Operative Upgrade (1060) activates normally.
        int at = player.World.RpcSnapshot().Count;
        player.SendRpc(SelfCast(1060));
        await player.WaitUntilAsync(() => player.World.RpcSnapshot().Skip(at).Any(r =>
            ManageBonusRecord.TryDecode(r.Bytes, out var m) && m is { SourceId: 1060, AddRemoveType: 0 }),
            "Operative Upgrade activates out of combat", TimeSpan.FromSeconds(10));

        // 2) Enter PvP close combat with OocBuffSpar (sets ConditionStateFlags InCombatBit 0x00100000).
        player.SendRpc($"40 {HandleOf(oppView)} 01 6b");
        await player.WaitForRpcAsync("46", TimeSpan.FromSeconds(12));

        // 3) In combat: Soldier Upgrade (1061, TestFunction 5) deflects with 30s reuse + 0xc6002776 [0,0,0,0], no 80 bc.
        at = player.World.RpcSnapshot().Count;
        player.SendRpc(SelfCast(1061));
        await player.WaitUntilAsync(() => player.World.RpcSnapshot().Skip(at).Any(r =>
            r.Bytes.Length >= 25 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x67 &&
            BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(6)) == 0xc6002776u &&
            r.Bytes[10] == 1 && BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(11)) == 1061u &&
            r.Bytes[22] == 0x08),
            "Soldier Upgrade 0xc6002776 deflection line in combat", TimeSpan.FromSeconds(10));
        var snap = player.World.RpcSnapshot().Skip(at).ToList();
        int idxReuse = snap.FindIndex(r => BytePattern.Parse("80 bd 01 25 04 04 00 00 f0 41 01").Occurs(r.Bytes));
        int idxLine = snap.FindIndex(r => r.Bytes.Length >= 15 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x67 &&
            BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(6)) == 0xc6002776u);
        Check.That(idxReuse >= 0 && idxLine > idxReuse, $"Expected 30s reuse ({idxReuse}) before 0xc6002776 ({idxLine})");
        Check.That(!snap.Any(r => ManageBonusRecord.TryDecode(r.Bytes, out var m) && m is { SourceId: 1061, AddRemoveType: 0 }),
            "Soldier Upgrade must not apply 80 bc while in combat");

        // 4) Still in combat: toggling OFF Operative Upgrade (1060) succeeds, and Hyper-Speed (12) still activates.
        at = player.World.RpcSnapshot().Count;
        player.SendRpc(SelfCast(1060));
        await player.WaitUntilAsync(() => player.World.RpcSnapshot().Skip(at).Any(r =>
            ManageBonusRecord.TryDecode(r.Bytes, out var m) && m is { SourceId: 1060, AddRemoveType: 1 }),
            "Operative Upgrade toggles off in combat", TimeSpan.FromSeconds(10));

        at = player.World.RpcSnapshot().Count;
        player.SendRpc(SelfCast(12));
        await player.WaitUntilAsync(() => player.World.RpcSnapshot().Skip(at).Any(r =>
            r.Bytes.Length >= 15 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x67 &&
            BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(6)) == 0x7c0000e6u),
            "Hyper-Speed still activates in combat", TimeSpan.FromSeconds(10));

        Check.Equal(0, player.World.Problems.Count, "Out-of-combat buffs wire parsing");
        Console.WriteLine("Operative Upgrade activate/toggle-off, Soldier Upgrade in-combat 0xc6002776 deflection, and Hyper-Speed in-combat verified.");
    }

    private static async Task AbilityStealthLines(ScenarioContext context)
    {
        static (ushort, ushort)[] BuildLoadout(params ushort[] targets)
        {
            var closure = new HashSet<ushort> { 2, 17 };
            foreach (ushort t in targets)
            {
                closure.Add(t);
                foreach (ushort req in hds.AbilityPrerequisites.Current.Closure(t).Keys)
                    closure.Add(req);
            }
            return closure.Order().Select(id => (id, (ushort)50)).ToArray();
        }

        static byte[] ToolCast(ushort ability, byte slot)
        {
            byte[] req = new byte[43];
            req[0] = 0x80;
            req[1] = 0xb9;
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(2), ability);
            req[36] = 0x08;
            req[37] = slot;
            return req;
        }

        static async Task<RpcRecord> WaitForStealth8167Async(HeadlessPlayer player, int since, uint stringId,
            byte flag, ushort ability, string expectedCaster, string expectedTarget, int[] expectedValues, string label)
        {
            RpcRecord? match = null;
            await player.WaitUntilAsync(() =>
            {
                match = player.World.RpcSnapshot().Skip(since).FirstOrDefault(r =>
                {
                    if (r.Bytes.Length < 25 || r.Bytes[0] != 0x81 || r.Bytes[1] != 0x67) return false;
                    if (BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(6)) != stringId) return false;
                    if (r.Bytes[10] != flag) return false;
                    if (BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(11)) != ability) return false;
                    if (r.Bytes[22] != 0x08) return false;
                    ushort n1Off = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(2));
                    ushort n2Off = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(4));
                    ushort valOff = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(19));
                    if (valOff + 2 + expectedValues.Length * 4 > r.Bytes.Length) return false;
                    ushort len1 = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(n1Off));
                    ushort len2 = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(n2Off));
                    string n1 = System.Text.Encoding.ASCII.GetString(r.Bytes, n1Off + 2, len1 - 1);
                    string n2 = System.Text.Encoding.ASCII.GetString(r.Bytes, n2Off + 2, len2 - 1);
                    if (n1 != expectedCaster || n2 != expectedTarget) return false;
                    if (BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(valOff)) != expectedValues.Length) return false;
                    for (int i = 0; i < expectedValues.Length; i++)
                        if (BinaryPrimitives.ReadInt32LittleEndian(r.Bytes.AsSpan(valOff + 2 + i * 4)) != expectedValues[i])
                            return false;
                    return true;
                });
                return match != null;
            }, label, TimeSpan.FromSeconds(15));
            return match!;
        }

        static async Task WaitForSilentRefusalAsync(HeadlessPlayer player, int since, ushort ability, string label)
        {
            byte[] expected = hds.AbilityRefusals.Encode(new hds.AbilityRefusals.Record(ability, hds.AbilityRefusals.NoClientMessage));
            await player.WaitUntilAsync(() =>
                player.World.RpcSnapshot().Skip(since).Any(r => r.Bytes.SequenceEqual(expected)),
                label, TimeSpan.FromSeconds(10));
        }

        static void AssertNoBroadcastSince(HeadlessPlayer player, int since, string contextLabel)
        {
            bool anyBroadcast = player.World.RpcSnapshot().Skip(since).Any(r =>
                r.Bytes.Length > 2 && r.Bytes[0] == 0x2e &&
                System.Text.Encoding.ASCII.GetString(r.Bytes).Contains("BROADCAST", StringComparison.Ordinal));
            Check.That(!anyBroadcast, $"{contextLabel}: no synthetic BROADCAST text");
        }

        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("StealthSpy")
            {
                X = 17000, Y = 495, Z = 6650, Rotation = 128, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 1,
                Items = new[] { (39, 1268u, 1), (40, 460u, 1) }, // Disguise Mask (SWAT) names 1114; GO 615 names 120
                OwnedLoadedAbilities = BuildLoadout(151, 120, 175, 366)
            },
            new CharacterSeed("StealthWatcher")
            {
                X = 17000, Y = 495, Z = 6400, Rotation = 0, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 2,
                OwnedLoadedAbilities = BuildLoadout(293)
            });
        var spy = players[0];
        var watcher = players[1];

        await spy.WaitForViewNamedAsync(watcher.Handle);
        await watcher.WaitForViewNamedAsync(spy.Handle);

        // Wait for hidden grants 1111/1114/1116 on spy
        foreach (string grant in new[] { "80 b2 57 04 ?? ?? 08 02", "80 b2 5a 04 ?? ?? 08 02", "80 b2 5c 04 ?? ?? 08 02" })
        {
            var pattern = BytePattern.Parse(grant);
            await spy.WaitUntilAsync(() => spy.World.RpcSnapshot().Any(r => pattern.IsMatch(r.Bytes)),
                "spy hidden grant " + grant, TimeSpan.FromSeconds(10));
        }

        // Activate Stealth Countermeasures (293) on watcher so SA=93 deterministically detects Sneak at 4m
        Cast(watcher, 293);
        await watcher.WaitForRpcAsync(ModPattern(293, 204));

        // 1) In front of enemy watcher (4m): Disguise (1114) and Invisibility (1116) emit stock near-enemy 81 67 + silent 80 ba (10)
        int at = spy.World.RpcSnapshot().Count;
        spy.SendRpc(ToolCast(1114, 39));
        await WaitForStealth8167Async(spy, at, 0x7a00014a, 1, 0, spy.Handle, watcher.Handle, new[] { 0 }, "Disguise near-enemy 0x7a00014a");
        await WaitForSilentRefusalAsync(spy, at, 1114, "Disguise silent 80 ba");
        AssertNoBroadcastSince(spy, at, "Disguise near-enemy");

        at = spy.World.RpcSnapshot().Count;
        spy.SendRpc(ToolCast(1116, 40));
        await WaitForStealth8167Async(spy, at, 0x5e0000b0, 1, 0, spy.Handle, watcher.Handle, new[] { 0 }, "Invisibility near-enemy 0x5e0000b0");
        await WaitForSilentRefusalAsync(spy, at, 1116, "Invisibility silent 80 ba");
        AssertNoBroadcastSince(spy, at, "Invisibility near-enemy");

        // 2) Impart Invisibility (366) on self -> 0xc6001e19 + silent 80 ba (10)
        at = spy.World.RpcSnapshot().Count;
        Cast(spy, 366);
        await WaitForStealth8167Async(spy, at, 0xc6001e19, 1, 0, spy.Handle, "", new[] { 0 }, "Impart Invisibility self 0xc6001e19");
        await WaitForSilentRefusalAsync(spy, at, 366, "Impart Invisibility silent 80 ba");
        AssertNoBroadcastSince(spy, at, "Impart Invisibility self");

        // 3) Move spy behind watcher (z=6100, 3m behind facing +Z): activate Disguise, Invisibility, and Sneak
        await HelperDuelMoveAsync(spy, 17000, 495, 6100, "behind-watcher");

        at = spy.World.RpcSnapshot().Count;
        spy.SendRpc(ToolCast(1114, 39));
        await WaitForStealth8167Async(spy, at, 0x7c000016, 1, 1114, spy.Handle, spy.Handle, new[] { 0 }, "Disguise activated 0x7c000016");
        Cast(spy, 1114); // toggle off
        await spy.WaitForRpcAsync(ModPattern(1114, 881, true));

        at = spy.World.RpcSnapshot().Count;
        spy.SendRpc(ToolCast(1116, 40));
        await WaitForStealth8167Async(spy, at, 0xc6000056, 1, 1116, spy.Handle, spy.Handle, new[] { 0 }, "Invisibility activated 0xc6000056");
        Cast(spy, 1116); // toggle off
        await spy.WaitForRpcAsync(ModPattern(1116, 881, true));

        at = spy.World.RpcSnapshot().Count;
        Cast(spy, 1111);
        await WaitForStealth8167Async(spy, at, 0x7c00000a, 1, 1111, spy.Handle, spy.Handle, new[] { 50, 0 }, "Sneak activated 0x7c00000a");

        // 4) Walk spy back in front of watcher while sneaking (2.5m <= 3m L50 detection range) -> periodic SneakTest emits 0x7a00012e to watcher & 0x5e00005f to spy
        int spyRevealAt = spy.World.RpcSnapshot().Count;
        int watcherRevealAt = watcher.World.RpcSnapshot().Count;
        await HelperDuelMoveAsync(spy, 17000, 495, 6650, "front-of-watcher");
        await WaitForStealth8167Async(watcher, watcherRevealAt, 0x7a00012e, 1, 0, watcher.Handle, spy.Handle, new[] { 0 }, "Watcher caught sneaker 0x7a00012e");
        await WaitForStealth8167Async(spy, spyRevealAt, 0x5e00005f, 0, 0, watcher.Handle, spy.Handle, new[] { 0 }, "Sneaker detected 0x5e00005f");

        Check.Equal(0, players.Sum(p => p.World.Problems.Count), "Stealth lines wire parsing");
        Console.WriteLine("Disguise/Invisibility/Sneak activations, near-enemy & self-Impart refusals, and Sneak reveal 81 67 lines verified.");
    }

    private static async Task AbilityStockRefusals(ScenarioContext context)
    {
        static (ushort, ushort)[] BuildLoadout(params ushort[] targets)
        {
            var closure = new HashSet<ushort> { 2, 17 };
            foreach (ushort t in targets)
            {
                closure.Add(t);
                foreach (ushort req in hds.AbilityPrerequisites.Current.Closure(t).Keys)
                    closure.Add(req);
            }
            return closure.Order().Select(id => (id, (ushort)50)).ToArray();
        }

        static byte[] TargetedCast(ushort ability, ViewCreation target)
        {
            byte[] req = WireFormat.FromHex(
                "80 b9 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 08 6b 00 00 00 00 00");
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(2), ability);
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(4), target.ViewId);
            BinaryPrimitives.WriteUInt16LittleEndian(req.AsSpan(6), target.SpawnId);
            return req;
        }

        static async Task ExpectRefusalAsync(HeadlessPlayer actor, int since, ushort ability, uint expectedReason, string label)
        {
            byte[] expected = hds.AbilityRefusals.Encode(new hds.AbilityRefusals.Record(ability, expectedReason));
            await actor.WaitUntilAsync(() =>
                actor.World.RpcSnapshot().Skip(since).Any(r => r.Bytes.SequenceEqual(expected)),
                label, TimeSpan.FromSeconds(10));
            bool anyBroadcast = actor.World.RpcSnapshot().Skip(since).Any(r =>
                r.Bytes.Length > 2 && r.Bytes[0] == 0x2e &&
                System.Text.Encoding.ASCII.GetString(r.Bytes).Contains("BROADCAST", StringComparison.Ordinal));
            Check.That(!anyBroadcast, $"{label}: no synthetic BROADCAST text");
        }

        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("RefusalCaster")
            {
                X = 17000, Y = 495, Z = 6400, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 1, OwnedLoadedAbilities = BuildLoadout(77, 416, 12)
            },
            new CharacterSeed("RefusalEnemy")
            {
                X = 17200, Y = 495, Z = 6400, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 2, OwnedLoadedAbilities = BuildLoadout(1006, 314, 355)
            },
            new CharacterSeed("RefusalFriend")
            {
                X = 17000, Y = 495, Z = 6600, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 1
            });
        var caster = players[0];
        var enemy = players[1];
        var friend = players[2];

        var enemyView = await caster.WaitForViewNamedAsync(enemy.Handle);
        var friendView = await caster.WaitForViewNamedAsync(friend.Handle);
        var casterViewOnEnemy = await enemy.WaitForViewNamedAsync(caster.Handle);

        // 1) Repair RSI (77) on hostile player -> ErrorID 28 (NotFriendlyTarget)
        int at = caster.World.RpcSnapshot().Count;
        caster.SendRpc(TargetedCast(77, enemyView));
        await ExpectRefusalAsync(caster, at, 77, hds.AbilityRefusals.NotFriendlyTarget, "Repair RSI on hostile -> 28");

        // 2) Rejuvenate (416) on living friend -> ErrorID 29 (NotDeadFriendlyTarget)
        at = caster.World.RpcSnapshot().Count;
        caster.SendRpc(TargetedCast(416, friendView));
        await ExpectRefusalAsync(caster, at, 416, hds.AbilityRefusals.NotDeadFriendlyTarget, "Rejuvenate on living friend -> 29");

        // 3) Move friend 25 m east (> 20 m Repair RSI range) -> ErrorID 34 (TargetOutOfRange)
        await HelperDuelMoveAsync(friend, 19500, 495, 6400, "friend-out-of-range");
        at = caster.World.RpcSnapshot().Count;
        caster.SendRpc(TargetedCast(77, friendView));
        await ExpectRefusalAsync(caster, at, 77, hds.AbilityRefusals.TargetOutOfRange, "Repair RSI on far friend -> 34");

        // 4) Enemy casts Vector (355, Powerless) in Hacker Style (1006) + Upgrade Attacks (314) -> caster tries Hyper-Speed (12) -> ErrorID 4 (DisabledByVirus)
        enemy.SendRpc("80 b9 ee 03 00 00");
        await enemy.WaitForRpcAsync(ModPattern(1006, 342));
        Cast(enemy, 314);
        await enemy.WaitForRpcAsync(ModPattern(314, 342));
        enemy.SendRpc(TargetedCast(355, casterViewOnEnemy));
        await caster.WaitForRpcAsync(ModPattern(355, 96), TimeSpan.FromSeconds(10));

        at = caster.World.RpcSnapshot().Count;
        Cast(caster, 12);
        await ExpectRefusalAsync(caster, at, 12, hds.AbilityRefusals.DisabledByVirus, "Powerless Hyper-Speed -> 4");

        Check.Equal(0, players.Sum(p => p.World.Problems.Count), "Stock refusals wire parsing");
        Console.WriteLine("Stock 80 ba refusals 28 (NotFriendlyTarget), 29 (NotDeadFriendlyTarget), 34 (TargetOutOfRange), and 4 (DisabledByVirus) verified.");
    }

    /// <summary>
    /// End-to-end wire proof for Impart Invisibility (366) team-only enforcement (80 ba 32 NotGroupTarget),
    /// stock 81 67 success/already-invisible lines (0xc60001a8 / 0xc60002bd / 0xc60020c1), and Smoke Bomb (364)
    /// missing Invisibility Belt line (0xc60027fc).
    /// </summary>
    private static async Task AbilityImpartInvisibility(ScenarioContext context)
    {
        static (ushort, ushort)[] BuildLoadout(params ushort[] targets)
        {
            var closure = new HashSet<ushort> { 2, 17 };
            foreach (ushort t in targets)
            {
                closure.Add(t);
                foreach (ushort req in hds.AbilityPrerequisites.Current.Closure(t).Keys)
                    closure.Add(req);
            }
            return closure.Order().Select(id => (id, (ushort)50)).ToArray();
        }

        static byte[] TargetedCast(ushort abilityId, ushort viewId, ushort spawnId)
        {
            byte[] pak = new byte[43];
            pak[0] = 0x80; pak[1] = 0xb9;
            BinaryPrimitives.WriteUInt16LittleEndian(pak.AsSpan(2), abilityId);
            BinaryPrimitives.WriteUInt16LittleEndian(pak.AsSpan(4), viewId);
            BinaryPrimitives.WriteUInt16LittleEndian(pak.AsSpan(6), spawnId);
            return pak;
        }

        static async Task WaitForRefusalAsync(HeadlessPlayer player, int since, ushort ability, uint reason, string label)
        {
            byte[] expected = hds.AbilityRefusals.Encode(new hds.AbilityRefusals.Record(ability, reason));
            await player.WaitUntilAsync(() =>
                player.World.RpcSnapshot().Skip(since).Any(r => r.Bytes.SequenceEqual(expected)),
                label, TimeSpan.FromSeconds(10));
        }

        static async Task WaitFor8167Async(HeadlessPlayer player, int since, uint stringId, byte flag, uint ability,
            string expectedCaster, string expectedTarget, int[] expectedValues, string label)
        {
            await player.WaitUntilAsync(() =>
                player.World.RpcSnapshot().Skip(since).Any(r =>
                {
                    if (r.Bytes.Length < 25 || r.Bytes[0] != 0x81 || r.Bytes[1] != 0x67) return false;
                    if (BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(6)) != stringId) return false;
                    if (r.Bytes[10] != flag) return false;
                    if (BinaryPrimitives.ReadUInt32LittleEndian(r.Bytes.AsSpan(11)) != ability) return false;
                    if (r.Bytes[22] != 0x08) return false;
                    ushort n1Off = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(2));
                    ushort n2Off = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(4));
                    ushort valOff = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(19));
                    if (valOff + 2 + expectedValues.Length * 4 > r.Bytes.Length) return false;
                    ushort len1 = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(n1Off));
                    ushort len2 = BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(n2Off));
                    string n1 = System.Text.Encoding.ASCII.GetString(r.Bytes, n1Off + 2, len1 - 1);
                    string n2 = System.Text.Encoding.ASCII.GetString(r.Bytes, n2Off + 2, len2 - 1);
                    if (n1 != expectedCaster || n2 != expectedTarget) return false;
                    if (BinaryPrimitives.ReadUInt16LittleEndian(r.Bytes.AsSpan(valOff)) != expectedValues.Length) return false;
                    for (int i = 0; i < expectedValues.Length; i++)
                        if (BinaryPrimitives.ReadInt32LittleEndian(r.Bytes.AsSpan(valOff + 2 + i * 4)) != expectedValues[i])
                            return false;
                    return true;
                }),
                label, TimeSpan.FromSeconds(15));
        }

        static void AssertNoBroadcastSince(HeadlessPlayer player, int since, string label)
        {
            bool anyBroadcast = player.World.RpcSnapshot().Skip(since).Any(r =>
                r.Bytes.Length > 2 && r.Bytes[0] == 0x2e &&
                System.Text.Encoding.ASCII.GetString(r.Bytes).Contains("BROADCAST", StringComparison.Ordinal));
            Check.That(!anyBroadcast, $"{label}: no synthetic BROADCAST text");
        }

        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("ImpartSpy")
            {
                X = 17000, Y = 495, Z = 6650, Rotation = 128, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 3,
                OwnedLoadedAbilities = BuildLoadout(366, 364, 1011)
            },
            new CharacterSeed("ImpartEnemy")
            {
                X = 17000, Y = 495, Z = 6400, Rotation = 0, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 1,
                OwnedLoadedAbilities = BuildLoadout(2)
            },
            new CharacterSeed("ImpartFriend")
            {
                X = 17250, Y = 495, Z = 6650, Rotation = 64, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 3,
                OwnedLoadedAbilities = BuildLoadout(2)
            },
            new CharacterSeed("ImpartOther")
            {
                X = 16750, Y = 495, Z = 6650, Rotation = 192, Level = 50,
                Experience = (int)hds.PlayerProgression.ExperienceForLevel(50),
                Health = 5000, MaxHealth = 5000, InnerStrength = 2000, MaxInnerStrength = 2000,
                Organization = 3,
                OwnedLoadedAbilities = BuildLoadout(2)
            });

        var spy = players[0];
        var enemy = players[1];
        var friend = players[2];
        var other = players[3];

        var enemyView = await spy.WaitForViewNamedAsync(enemy.Handle);
        var friendView = await spy.WaitForViewNamedAsync(friend.Handle);
        var otherView = await spy.WaitForViewNamedAsync(other.Handle);
        await friend.WaitForViewNamedAsync(spy.Handle);

        // 1) Hostile non-teammate -> 80 ba NotGroupTarget (32), zero BROADCAST
        int at = spy.World.RpcSnapshot().Count;
        spy.SendRpc(TargetedCast(366, enemyView.ViewId, enemyView.SpawnId));
        await WaitForRefusalAsync(spy, at, 366, hds.AbilityRefusals.NotGroupTarget, "366 on hostile -> NotGroupTarget (32)");
        AssertNoBroadcastSince(spy, at, "366 on hostile");

        // 2) Friendly non-teammate -> 80 ba NotGroupTarget (32), zero BROADCAST
        await Task.Delay(600);
        at = spy.World.RpcSnapshot().Count;
        spy.SendRpc(TargetedCast(366, otherView.ViewId, otherView.SpawnId));
        await WaitForRefusalAsync(spy, at, 366, hds.AbilityRefusals.NotGroupTarget, "366 on non-team friend -> NotGroupTarget (32)");
        AssertNoBroadcastSince(spy, at, "366 on non-team friend");

        // 3) Form team (friend invites spy) -> 366 succeeds with 0xc60001a8 (caster) + 0xc60002bd (friend)
        int invAt = spy.World.RpcSnapshot().Count;
        friend.SendRpc(GroupInvite(Team, spy.Handle, ""));
        await spy.WaitUntilAsync(() => spy.World.RpcSnapshot().Skip(invAt).Any(r =>
            r.Bytes.Length >= 4 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8f && r.Bytes[2] == 0x0c && r.Bytes[3] == 0x00),
            "spy receives team invite", TimeSpan.FromSeconds(8));
        spy.SendRpc(InviteAnswer(Team, 0, friend.Handle));
        await spy.WaitUntilAsync(() => spy.World.RpcSnapshot().Skip(invAt).Any(r =>
            r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x8e),
            "spy joins team", TimeSpan.FromSeconds(8));

        await Task.Delay(600);
        int spyAt = spy.World.RpcSnapshot().Count;
        int friendAt = friend.World.RpcSnapshot().Count;
        spy.SendRpc(TargetedCast(366, friendView.ViewId, friendView.SpawnId));
        await WaitFor8167Async(spy, spyAt, hds.AbilityMessages.ImpartInvisibilityCaster, 1, 629, spy.Handle, friend.Handle,
            new[] { 0 }, "Caster 0xc60001a8 on teammate");
        await WaitFor8167Async(friend, friendAt, hds.AbilityMessages.ImpartInvisibilityTarget, 0, 629, spy.Handle, friend.Handle,
            new[] { 0 }, "Target 0xc60002bd on teammate");
        AssertNoBroadcastSince(spy, spyAt, "366 success caster");
        AssertNoBroadcastSince(friend, friendAt, "366 success target");

        // 4) Wait 10 s reuse, repeat 366 on already-invisible teammate -> 0xc60020c1 + silent 80 ba (10), zero BROADCAST
        await Task.Delay(10500);
        at = spy.World.RpcSnapshot().Count;
        spy.SendRpc(TargetedCast(366, friendView.ViewId, friendView.SpawnId));
        await WaitFor8167Async(spy, at, hds.AbilityMessages.ImpartInvisibilityAlreadyInvisible, 1, 629, spy.Handle, friend.Handle,
            new[] { 0 }, "Already invisible 0xc60020c1");
        await WaitForRefusalAsync(spy, at, 366, hds.AbilityRefusals.NoClientMessage, "Already invisible silent 80 ba (10)");
        AssertNoBroadcastSince(spy, at, "366 already invisible");

        // 5) Smoke Bomb (364) in Spy Style (1011) without Invisibility Belt -> 0xc60027fc (ability 364), zero BROADCAST
        Cast(spy, 1011);
        await Task.Delay(600);
        at = spy.World.RpcSnapshot().Count;
        Cast(spy, 364);
        await WaitFor8167Async(spy, at, hds.AbilityMessages.SmokeBombMissingBelt, 1, 364, spy.Handle, spy.Handle,
            new[] { 0 }, "Smoke Bomb missing belt 0xc60027fc");
        AssertNoBroadcastSince(spy, at, "Smoke Bomb missing belt");

        Check.Equal(0, players.Sum(p => p.World.Problems.Count), "Impart Invisibility wire parsing");
        Console.WriteLine("Impart Invisibility team refusal (80 ba 32), stock 81 67 success/already-invisible, and Smoke Bomb missing-belt 81 67 verified.");
    }
}
