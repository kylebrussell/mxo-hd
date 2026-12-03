using System.Buffers.Binary;
using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class AwakenedTacticalTogglesMode : NativeQaMode
{
    // PR387 stock PacketLog b8a419336ce8, lines 2656–2657 and 4034–4035.
    private const string StockCloseCombat = "80b91100050003000000000000000000000000000000000000000000bd163400000000ff086b0000000000";
    private const string StockToggle = "80b909000500030000000000000000000000000000000000000000000000000000000000086b0000000000";

    public override string Name => "ability-parity-awakened-tactical-toggles";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 9, 15 }, CombatFixtureLoadout.CasterX, CombatFixtureLoadout.CasterZ,
        Array.Empty<string>(), Array.Empty<string>(), new[]
        {
            "UPDATE characters SET y=495,healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000 WHERE charId=110",
            $"DELETE FROM inventory WHERE charId=110 AND slot={CombatFixtureWeapons.HandSlot}",
            "UPDATE characters SET x=24800,y=495,z=-1198 WHERE charId=6111"
        }, DevCommands: true, loadAbilityAncestors: true, testMobFixture: CombatFixtureLoadout.MeleeCsv,
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            "Target the 30,000 HP Melee Dummy 3 m west. Start in Self Defense with no ranged weapon equipped. Enter Close Combat; use a non-Block tactic.",
            "Enable Energized Attacks (9) from Actions. Check the on record and repeated in-combat FX 0x2800070c. Attempt Precise Blow (15) and verify exactly one line appears: \"You may not use this ability when Energized Attacks is running.\" (81 67 0xc6001a9b, ability 9, [0], then silent 80 ba 0f 00 00 00 6b 0a 00 ...); no \"You cannot activate ... while using this tactic.\" Turn 9 off and verify its FX stops.",
            "Enable Precise Blow (15) and check the on record and repeated in-combat FX 0x280006ff. Try Energized Attacks before turning it off and verify exactly one line appears: \"You may not use this ability when Precise Blow is running.\" (81 67 0xc6001a9f, ability 9, [0], then silent 80 ba 09 00 00 00 6b 0a 00 ...). Turn 15 off and verify no continued FX.",
            "Record stock gating at rest separately if tested. Keep exact activation, on/off, and FX records. The NPC's random rounds are not a statistical damage benchmark."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var observer = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend", stockCharacterLoad: true);
        context.Helpers.Add(observer.Handle, observer);
        await observer.EnterWorldAsync();
        await observer.WaitForViewNamedAsync(CombatFixtureLoadout.DummyName);
        if (context.StockProbe is not { } actor) return Array.Empty<byte>();

        await actor.EnterWorldAsync();
        var watching = await observer.WaitForViewNamedAsync(actor.Handle);
        var dummy = await actor.WaitForViewNamedAsync(CombatFixtureLoadout.DummyName);
        uint target = DuelPackets.Handle(dummy.ViewId, dummy.SpawnId);
        string handle = WireFormat.ToHex(BitConverter.GetBytes(target));
        actor.World.SendRpcs(Targeted(StockCloseCombat, 17, target), WireFormat.FromHex($"40 {handle} 01 6b"));
        await actor.WaitForRpcAsync("47");

        var samples = new[]
        {
            (On: (ushort)9, Blocked: (ushort)15, Effect: 0x2800070cu),
            (On: (ushort)15, Blocked: (ushort)9, Effect: 0x280006ffu)
        };
        var proof = new List<object>();
        foreach (var sample in samples)
        {
            int actorAt = actor.World.ViewSnapshot().Count;
            int observerAt = observer.World.ViewSnapshot().Count;
            var ownEffect = Effect(sample.Effect, 2, own: true);
            var otherEffect = Effect(sample.Effect, watching.ViewId, own: false);
            actor.SendRpc(Targeted(StockToggle, sample.On, target));
            await actor.WaitForRpcAsync($"80 bd 05 {EvidenceRetestWire.Le(sample.On)} 00 00 00 00 00 01");
            await actor.WaitUntilAsync(() => actor.World.ViewSnapshot().Skip(actorAt).Count(ownEffect.Occurs) >= 2 &&
                observer.World.ViewSnapshot().Skip(observerAt).Count(otherEffect.Occurs) >= 2,
                $"Repeated {sample.On} FX on self and observer", TimeSpan.FromSeconds(10));

            string refusal = $"80 ba {EvidenceRetestWire.Le(sample.Blocked)} 00 00 6b 0a 00 00 00 00 00 00 00 00 00 00 00";
            var denialPattern = BytePattern.Parse(refusal);
            uint line = sample.Blocked == 15 ? 0xc6001a9bu : 0xc6001a9fu; // ID_CLIENT_ABILITY_PRECISE_BLOW_FAIL / ENERGIZED_ATTACKS_FAIL
            var localizedPattern = BytePattern.Parse($"81 67 17 00 ?? ?? {WireFormat.ToHex(BitConverter.GetBytes(line))} 01 09 00 00 00");
            var chatPattern = BytePattern.Parse("2e");
            int rpcStart = actor.World.RpcSnapshot().Count;
            byte[] request = Targeted(StockToggle, sample.Blocked, target);
            actor.SendRpc(request);
            var denied = await actor.WaitForRpcAsync(refusal);
            int afterConflict = actor.World.ViewSnapshot().Count;
            await actor.WaitUntilAsync(() => actor.World.ViewSnapshot().Skip(afterConflict).Any(ownEffect.Occurs),
                "The existing tactic continues pulsing after refusal", TimeSpan.FromSeconds(4));
            actor.SendRpc(Targeted(StockToggle, sample.On, target));
            await actor.WaitForRpcAsync($"80 bd 05 {EvidenceRetestWire.Le(sample.On)} 00 00 00 00 00 00");
            int offAt = actor.World.ViewSnapshot().Count;
            await Task.Delay(TimeSpan.FromSeconds(1.4));
            var reply = actor.World.RpcSnapshot().Skip(rpcStart).ToArray();
            int denialCount = reply.Count(packet => denialPattern.IsMatch(packet.Bytes));
            int localizedCount = reply.Count(packet => localizedPattern.IsMatch(packet.Bytes));
            int chatCount = reply.Count(packet => chatPattern.IsMatch(packet.Bytes));
            Check.Equal(1, denialCount, "One action refusal");
            Check.Equal(1, localizedCount, "One shipped _Test line (general.py) names Energized Attacks");
            Check.Equal(0, chatCount, "No duplicate tactical chat");
            proof.Add(new { sample.On, sample.Blocked, sample.Effect, Request = Convert.ToHexString(request),
                Denial = denied.Hex, denialCount, localizedCount, chatCount });
            Check.That(!actor.World.ViewSnapshot().Skip(offAt).Any(ownEffect.Occurs),
                $"No {sample.On} update after toggle off");
        }

        Check.Equal(0, actor.World.Problems.Count + observer.World.Problems.Count, "Tactical toggle framing");
        await File.WriteAllTextAsync(Path.Combine(context.OutputDirectory, "awakened-tactical-toggles.json"),
            JsonSerializer.Serialize(proof, new JsonSerializerOptions { WriteIndented = true }));
        return Array.Empty<byte>();
    }

    private static byte[] Targeted(string stock, ushort ability, uint target)
    {
        byte[] request = Convert.FromHexString(stock);
        BinaryPrimitives.WriteUInt16LittleEndian(request.AsSpan(2), ability);
        BinaryPrimitives.WriteUInt32LittleEndian(request.AsSpan(4), target);
        return request;
    }

    private static BytePattern Effect(uint effect, ushort view, bool own)
    {
        byte[] payload = ServerPackets.BuildPlayerAbilityEffect(effect, 0, own);
        string viewPrefix = own ? "" : EvidenceRetestWire.Le(view) + " ";
        return BytePattern.Parse(viewPrefix + WireFormat.ToHex(payload[..^1]) + " ??");
    }
}
