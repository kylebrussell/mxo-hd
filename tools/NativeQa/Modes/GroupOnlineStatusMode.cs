using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class GroupOnlineStatusMode : NativeQaMode
{
    private const int CsrX = 17000, MateX = 17120, CapBX = 17120, Y = 495, Z = 2300, CapBZ = 2420;
    private const uint Owner = 110;
    private const string Crewmate = "QAFriend", OtherCaptain = "QAOther";

    public override string Name => "group-online-status";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};"
        },
        new[]
        {
            Scenarios.GroupOnlineStatusSeedSql("CSR_Tester", Crewmate, OtherCaptain),
            $"UPDATE characters SET x={MateX},y={Y},z={Z},rotation=192 WHERE handle='{Crewmate}';",
            $"UPDATE characters SET x={CapBX},y={Y},z={CapBZ},rotation=192 WHERE handle='{OtherCaptain}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing crewmate {Crewmate} ({MateX},{Y},{Z}) and faction peer captain {OtherCaptain} ({CapBX},{Y},{CapBZ}). No movement or dev commands needed.",
            $"Open BOTH the Crew window ({Scenarios.GroupPresenceCrewAName}: CSR_Tester + {Crewmate} online) and the Faction window ({Scenarios.GroupPresenceFactionName}: {Scenarios.GroupPresenceCrewAName} + {Scenarios.GroupPresenceCrewBName} online).",
            $"Submit {{\"actor\":\"{Crewmate}\",\"action\":\"group-presence\",\"step\":\"relog\"}} -> confirm 76 02 <charId> 00 then 01 updates {Crewmate} offline then online in the Crew window (no 76 01). Then submit {{\"actor\":\"{OtherCaptain}\",\"action\":\"group-presence\",\"step\":\"relog\"}} -> confirm 76 01 <crewId> 00 then 01 updates {Scenarios.GroupPresenceCrewBName} offline then online in the Faction window."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (MateX, Z), (CapBX, CapBZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var mate = await HeadlessPlayer.LoginAsync(context.Address, Crewmate, Crewmate);
        context.Helpers.Add(Crewmate, mate);
        await mate.EnterWorldAsync();
        var otherCap = await HeadlessPlayer.LoginAsync(context.Address, OtherCaptain, OtherCaptain);
        context.Helpers.Add(OtherCaptain, otherCap);
        await otherCap.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, mate);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();

            probe.SkipReceived();
            int facBefore = probe.Received("76 01").Count;
            await SendActionAsync(mate, JsonDocument.Parse("{\"step\":\"relog\"}").RootElement, context.Address, context.Helpers);
            await probe.WaitForRpcAsync(
                rpc => Scenarios.MatchesGroupOnlineRpc(rpc.Bytes, Scenarios.GroupTypeCrew, mate.CharId, online: false),
                "StockProbe receives 76 02 crewmate offline");
            await probe.WaitForRpcAsync(
                rpc => Scenarios.MatchesGroupOnlineRpc(rpc.Bytes, Scenarios.GroupTypeCrew, mate.CharId, online: true),
                "StockProbe receives 76 02 crewmate online");
            Check.Equal(facBefore, probe.Received("76 01").Count, "Non-captain relog emits no 76 01");

            probe.SkipReceived();
            int crewBefore = probe.Received("76 02").Count;
            await SendActionAsync(otherCap, JsonDocument.Parse("{\"step\":\"relog\"}").RootElement, context.Address, context.Helpers);
            await probe.WaitForRpcAsync(
                rpc => Scenarios.MatchesGroupOnlineRpc(rpc.Bytes, Scenarios.GroupTypeFaction, Scenarios.GroupPresenceCrewBId, online: false),
                "StockProbe receives 76 01 faction crew offline");
            await probe.WaitForRpcAsync(
                rpc => Scenarios.MatchesGroupOnlineRpc(rpc.Bytes, Scenarios.GroupTypeFaction, Scenarios.GroupPresenceCrewBId, online: true),
                "StockProbe receives 76 01 faction crew online");
            Check.Equal(crewBefore, probe.Received("76 02").Count, "Other crew captain relog emits no 76 02");
        }
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        ServerAddress address,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        if (actor.Handle is not (Crewmate or OtherCaptain))
            throw new ArgumentException($"Use {Crewmate} or {OtherCaptain} for group-presence actions.");
        string? step = request.GetProperty("step").GetString();
        if (step != "relog") throw new ArgumentException("Use step relog.");

        string handle = actor.Handle;
        actor.SendRpc("80 fc 00");
        await actor.WaitForRpcAsync("80 fd");
        actor.SendRpc("80 fe 00");
        actor.Dispose();
        await Task.Delay(TimeSpan.FromSeconds(1));

        var returned = await HeadlessPlayer.LoginAsync(address, handle, handle);
        await returned.EnterWorldAsync();
        helpers[handle] = returned;
        return new { actor = handle, relogged = true };
    }
}
