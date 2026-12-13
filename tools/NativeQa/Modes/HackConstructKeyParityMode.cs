using HeadlessClient;
using hds;
using MxoHd.PacketResearch;

namespace NativeQa.Modes;

public sealed class HackConstructKeyParityMode : NativeQaMode
{
    private const ushort HackConstructKey = UtilityAbilities.HackConstructKey; // 166
    private const byte Level = 50, Rank = 50;
    private const int X = 17000, Y = 495, Z = 6400, PeerX = 17220;
    private const uint Crew = Scenarios.CrewDisbandTarget, PeerCrew = Scenarios.CrewDisbandPeer,
        Faction = Scenarios.CrewDisbandFaction;
    private const long Info = 1000;
    private const ushort InnerStrength = 1000;
    private const string Unavailable = "Faction construct hacking is unavailable";

    private static readonly ushort[] Roots = { 2, 17, HackConstructKey };
    private static readonly ushort[] Loadout = Roots
        .Concat(Roots.SelectMany(id => AbilityPrerequisites.Current.Closure(id).Keys))
        .Distinct()
        .Order()
        .ToArray();

    public override string Name => "ability-parity-hack-construct-key";

    public override NativeQaModePlan Plan { get; } = new(
        Loadout, X, Z, Array.Empty<string>(), Array.Empty<string>(), new[]
        {
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},y={Y},cash={Info}," +
                $"healthC=3000,healthM=3000,innerStrC={InnerStrength},innerStrM={InnerStrength} WHERE charId=110",
            $"UPDATE char_abilities SET level={Rank} WHERE char_id=110",
            Scenarios.CrewDisbandFactionSql, Scenarios.CrewDisbandSeedSql("CSR_Tester"), $"""
            UPDATE characters SET crewId={Crew},factionId={Faction} WHERE charId=110;
            UPDATE characters SET x={PeerX},y={Y},z={Z},crewId={PeerCrew},factionId={Faction} WHERE handle='QAOther';
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
                SELECT crewId,charId,1,0,NOW() FROM characters WHERE charId=110 OR handle='QAOther';
            """
        },
        DevCommands: true,
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Level {Level}, rank {Rank}, Hack Construct Key ({HackConstructKey}) and its prerequisites loaded, {Info} Info and {InnerStrength}/{InnerStrength} IS, on open Mara NAV ({X},{Y},{Z}). CSR captains QACrew (rank 5) in QAFaction, led by offline QAOther's QAPeerCrew. The stock hardline booth never offers Hack Construct (use 7): clientrules.py also requires faction.isAtWarWithAnyone() and this server has no faction wars. '?hackconstruct' is the disclosed dev trigger for the same UtilityAbilities.HackConstruct gate that booth use 7 and 80 f6 call. Faction wars, construct capture, Info cost and 80 f7 are out of scope.",
            $"Step 1 (166 unloaded): Run '?qaunload {HackConstructKey}' and wait for 'QA loadout submitted through normal 80ae: unload {HackConstructKey}.' Then run '?hackconstruct'. Expect 'HackConstruct ability is required.' (0x60000025) and '[UTILITY] Hack Construct at a hardline: level 0'.",
            $"Step 2 (166 loaded, in a faction): Run '?qaload {HackConstructKey}' and wait for its 80ae notice. Then run '?hackconstruct'. Expect 'Faction construct hacking is unavailable: this server has no faction construct instances. No information was charged.' and '[UTILITY] Hack Construct at a hardline: level {Rank}'.",
            $"Step 3 (166 loaded, no faction): Open the people icon > Organization > Faction > Leave and confirm if asked. Expect 77 01 and an unaffiliated Faction panel (crew kept). Run '?hackconstruct'. Expect 'You must be in a faction to hack constructs.' (0x60000027). Through all three steps Info stays {Info} and IS stays {InnerStrength}: no cast bar, reuse or [ABILITY-COST] for {HackConstructKey}."
        },
        extraQaMetadata: new()
        {
            ["ScopedStockRows"] = $"{HackConstructKey}",
            ["NativeCloseableRows"] = 1,
            ["LoadedMemory"] = Loadout.Sum(AbilityMemory.Cost),
            ["MemoryCapacity"] = AbilityMemory.ForLevel(Level)
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        if (context.Server == null) return Array.Empty<byte>();
        var server = context.ActualServer ?? throw new InvalidOperationException("Expected disposable server.");
        var db = context.OwnedDatabase ?? throw new InvalidOperationException("Expected disposable database.");
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            $"Outdoor NAV at {X},{Y},{Z}");
        Check.That(Loadout.Sum(AbilityMemory.Cost) <= AbilityMemory.ForLevel(Level),
            $"Legal level-{Level} memory ({Loadout.Sum(AbilityMemory.Cost)}/{AbilityMemory.ForLevel(Level)})");
        Check.Equal(1L, await db.LongAsync($"""
            SELECT COUNT(*) FROM characters p JOIN crew_members m ON m.char_id=p.charId AND m.crew_id=p.crewId AND m.is_captain=1
            JOIN crews c ON c.id=p.crewId AND c.faction_id=p.factionId AND c.faction_rank=5
            WHERE p.charId=110 AND p.crewId={Crew} AND p.factionId={Faction} AND p.cash={Info} AND p.innerStrC={InnerStrength};
            """), "CSR starts as a non-leading crew captain in the seeded faction");

        using var actor = await HeadlessPlayer.LoginAsync(context.Address, "CSR_AbilityQA", "CSR_Tester", stockCharacterLoad: true);
        await actor.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(server, actor);
        int log = server.DebugLog().Length;
        int views = actor.World.ViewSnapshot().Count;

        // Step 1: 166 unloaded -> 0x60000025.
        actor.SendChat($"?qaunload {HackConstructKey}");
        await actor.WaitForTextAsync($"QA loadout submitted through normal 80ae: unload {HackConstructKey}.");
        actor.SendChat("?hackconstruct");
        await WaitForSystemStringAsync(UtilityAbilities.HackConstructAbilityFail, "Unloaded 166 refuses with 0x60000025");

        // Step 2: 166 loaded with a faction -> the unavailable notice.
        actor.SendChat($"?qaload {HackConstructKey}");
        await actor.WaitForTextAsync($"QA loadout submitted through normal 80ae: load {HackConstructKey}.");
        actor.SendChat("?hackconstruct");
        await actor.WaitForTextAsync(Unavailable);

        // Step 3: stock faction Leave (71 01), then both the dev trigger and 80 f6 -> 0x60000027.
        actor.SendRpc("71 01");
        await actor.WaitForRpcAsync("77 01");
        actor.SendChat("?hackconstruct");
        await WaitForSystemStringAsync(UtilityAbilities.HackConstructFactionFail, "Loaded 166 without a faction refuses with 0x60000027");
        actor.SendRpc("80 f6 d2 04 00 00 2e 16 00 00");
        await WaitForSystemStringAsync(UtilityAbilities.HackConstructFactionFail, "80 f6 shares the 0x60000027 faction refusal");

        string debug = server.DebugLog()[log..];
        Check.That(debug.Contains("[UTILITY] Hack Construct at a hardline: level 0", StringComparison.Ordinal) &&
            debug.Contains($"[UTILITY] Hack Construct at a hardline: level {Rank}", StringComparison.Ordinal),
            "The gate saw 166 unloaded and then loaded");
        Check.That(!debug.Contains($"[ABILITY-COST] char=110 ability={HackConstructKey} ", StringComparison.Ordinal),
            "No 166 cast or IS debit");
        Check.That(actor.World.ViewSnapshot().Skip(views).SelectMany(AbilityParityCoderSweepMode.InnerStrengthUpdates)
            .All(value => value == InnerStrength), $"IS stays {InnerStrength}");
        Check.Equal(Info, await db.LongAsync("SELECT cash FROM characters WHERE charId=110"), "No Info is charged");
        Check.Equal(0, actor.World.Problems.Count, "Hack Construct gate framing");
        Console.WriteLine("  Hack Construct Key (166) gate lines verified: 0x60000025 unloaded, unavailable notice in a faction, 0x60000027 after Leave");
        return Array.Empty<byte>();

        Task<RpcRecord> WaitForSystemStringAsync(uint stringId, string description)
        {
            byte[] line = DuelPackets.BuildSystemString(stringId);
            return actor.WaitForRpcAsync(r => BytePattern.IndexOf(r.Bytes, line, 0) >= 0, description);
        }
    }
}
