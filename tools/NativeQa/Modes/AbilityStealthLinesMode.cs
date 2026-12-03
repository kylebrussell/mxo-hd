using hds;
using HeadlessClient;
using MxoHd.PacketResearch;

namespace NativeQa.Modes;

/// <summary>Stock 81 67 Spy stealth/disguise activation, near-enemy refusal, Impart self-refusal, and sneak reveal lines.</summary>
public sealed class AbilityStealthLinesMode : NativeQaMode
{
    private const int Level = 50, X = 17000, Y = 495, Z = 6650, EnemyZ = 6400;
    private const ushort SneakParent = 151, DisguiseParent = 120, InvisibilityParent = 175, ImpartInvisibility = 366;
    private const ushort StealthCountermeasures = 293;
    // Disguise_Tool 615's AbilityPrerequisite names DisguiseAbility 120, so the stock client never offers it for 1114 (PR435:
    // "Disguise needs Error in order to be performed."). Disguise_Tool_SWAT 1268 ("Disguise Mask", level 20) names 1114.
    private const uint DisguiseToolGoid = 1268, InvisibilityBeltGoid = 460;
    // Stealth Countermeasures lasts 30 s with a 15 s reuse; re-cast it well inside the 30 s so detection stays live.
    public static readonly TimeSpan CountermeasuresRecast = TimeSpan.FromSeconds(20);
    private const int DisguiseSlot = 39, BeltSlot = 40;

    private static readonly ushort[] PlayerLoadout = DisablingShotMode.Closure(
        2, 17, SneakParent, DisguiseParent, InvisibilityParent, ImpartInvisibility).Order().ToArray();

    private static readonly ushort[] EnemyLoadout = DisablingShotMode.Closure(
        2, 17, StealthCountermeasures).Order().ToArray();

    public override string Name => "ability-stealth-lines";

    public override NativeQaModePlan Plan { get; } = new(
        PlayerLoadout, X, Z, Array.Empty<string>(),
        new[]
        {
            $"DELETE FROM inventory WHERE charId=110 AND (slot IN ({DisguiseSlot},{BeltSlot}) OR goid IN ({DisguiseToolGoid},{InvisibilityBeltGoid}))",
            $"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES (110,{DisguiseToolGoid},{DisguiseSlot},1,0),(110,{InvisibilityBeltGoid},{BeltSlot},1,0)"
        },
        new[]
        {
            PvpOpponentsFixture.NativeSql,
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={X},y={Y},healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId IN (110,6114)",
            $"UPDATE characters SET z={Z},rotation=128 WHERE charId=110",
            $"UPDATE characters SET z={EnemyZ},rotation=0 WHERE charId=6114",
            $"UPDATE char_abilities SET level={Level} WHERE char_id=110",
            "DELETE FROM char_abilities WHERE char_id=6114",
            "INSERT INTO char_abilities (char_id,slot,ability_id,level,is_loaded) VALUES " +
                string.Join(",", EnemyLoadout.Select((id, slot) => $"(6114,{400 + slot},{AbilityMessages.AbilityGameObject(id)},{Level},1)"))
        },
        DevCommands: false,
        hotbarAbilities: new ushort[] { ImpartInvisibility },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_PVP_SERVER"] = "1",
            ["MXO_PVP_MAX_SAFE_LEVEL"] = "15"
        },
        readyMessages: new[]
        {
            $"Read-only L{Level} ({PlayerLoadout.Sum(AbilityMemory.Cost)}/{AbilityMemory.ForLevel(Level)} mem). CSR110 ({X},{Y},{Z}) carries Disguise Mask (SWAT) GO{DisguiseToolGoid} (slot {DisguiseSlot}) and Invisibility Belt GO{InvisibilityBeltGoid} (slot {BeltSlot}) with Sneak (151->1111), Disguise (120->1114), Invisibility (175->1116), Impart Invisibility (366, hotbar 1). QAEnemy stands 2.5 m north at ({X},{Y},{EnemyZ}) facing south (+Z) with Stealth Countermeasures (293, SA 93).",
            "1. Standing in front of QAEnemy (2.5 m): activate Disguise from Actions > Tools -> \"You cannot assume a disguise while enemies are watching you.\" (81 67 0x7a00014a [0] + silent 80 ba 10, no BROADCAST); activate Invisibility Belt from Actions > Tools -> \"You can not become Invisible near enemies.\" (81 67 0x5e0000b0 [0] + silent 80 ba 10, no BROADCAST).",
            "2. Target self (or clear target) and press slot 1 (Impart Invisibility 366) -> \"You may not use Impart Invisibility on yourself.\" (81 67 0xc6001e19 [0] + silent 80 ba 10, no BROADCAST).",
            "3. Walk behind QAEnemy (north of z=6400): activate Disguise -> \"You assume a disguise!\" (81 67 0x7c000016 [0]); toggle off; activate Invisibility Belt -> \"You become invisible!\" (81 67 0xc6000056 [0]); toggle off; activate Sneak (1111) -> \"You begin to sneak.\" (81 67 0x7c00000a [50, 0]).",
            "4. While still sneaking, walk back in front of QAEnemy (within 3 m south of QAEnemy) and wait <= 5 s -> \"You have been detected by QAEnemy!\" (81 67 0x5e00005f [0] on CSR110, 0x7a00012e on QAEnemy) and Sneak drops."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var enemy = await HeadlessPlayer.LoginAsync(context.Address, "QAEnemy", "QAEnemy", stockCharacterLoad: true);
        context.Helpers.Add("QAEnemy", enemy);
        await PvpOpponentsFixture.EnterAsync(enemy);
        enemy.SendRpc(WireFormat.FromHex("80 b9 25 01 00 00")); // Stealth Countermeasures 293 (SA 93 -> deterministic detect)
        await enemy.WaitForRpcAsync(r => ManageBonusRecord.TryDecode(r.Bytes, out var m) &&
            m is { SourceId: StealthCountermeasures, AddRemoveType: 0 }, "QAEnemy Stealth Countermeasures active");
        if (context.StockProbe is null && context.ActualServer is { } server)
            _ = KeepCountermeasuresAsync(enemy, server);
        return Array.Empty<byte>();
    }

    /// <summary>Keeps QAEnemy's 293 up for the whole native session (the PR1610 pass lost detection when it expired).</summary>
    private static async Task KeepCountermeasuresAsync(HeadlessPlayer enemy, ServerInstance server)
    {
        try
        {
            while (!server.HasExited)
            {
                await Task.Delay(CountermeasuresRecast);
                if (server.HasExited) return;
                enemy.SendRpc(WireFormat.FromHex("80 b9 25 01 00 00"));
            }
        }
        catch (Exception e) when (e is ObjectDisposedException or InvalidOperationException or IOException)
        {
            // The helper connection closed with the session.
        }
    }
}
