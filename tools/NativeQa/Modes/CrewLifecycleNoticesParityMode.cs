using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CrewLifecycleNoticesParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, FarX = 17120;
    private const int Y = 495, CsrZ = 2300, BackZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string Far = "QAFar";

    public override string Name => "crew-lifecycle-notices-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        CsrZ,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0,cash=500 WHERE charId={Owner};"
        },
        new[]
        {
            Scenarios.CrewLifecycleNoticesSeedSql(Owner, "CSR_Tester", Friend, Other, Far),
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192,cash=500 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={BackZ},rotation=0,cash=500 WHERE handle='{Other}';",
            $"UPDATE characters SET x={FarX},y={Y},z={BackZ},rotation=192,cash=500 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: {Friend} (Captain), CSR_Tester, and {Other} start in Rank-5 crew '{Scenarios.CrewLifecycleCrewName}' inside faction '{Scenarios.CrewLifecycleFactionName}' (led by {Far}'s Rank-1 crew '{Scenarios.CrewLifecycleLeadCrewName}'). All four are Zion (repZion=100) standing together.",
            $"Step 1 (CSR removed from crew -> 77 02 clean notice, NO bogus 'You have been booted from your team.'): Open People > Crew (confirm '{Friend} - C', CSR_Tester, '{Other}') and note same-crew/faction nameplates. Submit {{\"actor\":\"{Friend}\",\"action\":\"crew-lifecycle-notices-parity\",\"step\":\"friend-remove-csr\"}} -> expect chat 'You are no longer a member of the crew!' and 'You are no longer a member of the faction!', and NO 'You have been booted from your team.' line. Confirm People > Crew shows Create Crew, People > Faction is unaffiliated, and {Friend}/{Other}/{Far} nameplates lose same-crew/faction tint.",
            $"Step 2 (Re-join, Captain handoff, and Member Leave 71 02 -> live observer CrewID/FactionID clear): Submit {{\"actor\":\"{Friend}\",\"action\":\"crew-lifecycle-notices-parity\",\"step\":\"friend-invite-csr\"}} -> click Yes on the Crew Invite popup -> confirm CSR rejoins '{Scenarios.CrewLifecycleCrewName}' and '{Scenarios.CrewLifecycleFactionName}'. Submit {{\"actor\":\"{Friend}\",\"action\":\"crew-lifecycle-notices-parity\",\"step\":\"friend-promote-csr-and-other-leave\"}} -> expect 'CSR_Tester is now captain of the crew.' and '{Other} has left the crew.'. Confirm {Other}'s nameplate drops same-crew/faction tint live and right-clicking {Other} in world shows 'Recruit to Crew' enabled.",
            $"Step 3 (CSR removes {Friend} from crew -> live observer view update + Recruit to Crew re-enabled): In People > Crew, right-click {Friend} > Remove (confirm Yes if prompted). Expect '{Friend} has left the crew.' and {Friend} disappears from the Crew roster. Confirm {Friend}'s nameplate drops same-crew/faction tint live and right-clicking {Friend} in world immediately shows 'Recruit to Crew' enabled.",
            $"Step 4 (Re-recruit {Friend} via right-click -> Crew Disband 77 02 -> live observer view clear + Relog persistence): Right-click {Friend} in world > Recruit to Crew -> submit {{\"actor\":\"{Friend}\",\"action\":\"crew-lifecycle-notices-parity\",\"step\":\"friend-accept-csr\"}} -> confirm '{Friend} has joined the crew.' and nameplate returns to same-crew tint. In People > Crew click Disband (confirm Yes) -> expect 'You are no longer a member of the crew!' and 'You are no longer a member of the faction!', Crew and Faction windows clear, and {Friend}/{Far} nameplates drop same-crew/faction tint live. Relog CSR -> open People > Crew and People > Faction -> confirm CSR remains unaffiliated. 0 CRC drops."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, CsrZ), (FriendX, CsrZ), (OtherX, BackZ), (FarX, BackZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        var other = await HeadlessPlayer.LoginAsync(context.Address, Other, Other);
        context.Helpers.Add(Other, other);
        await other.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, other);

        var far = await HeadlessPlayer.LoginAsync(context.Address, Far, Far);
        context.Helpers.Add(Far, far);
        await far.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, far);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveCrewLifecycleNoticesParityAsync(probe, friend, other, far, context.OwnedDatabase!);
        }

        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(
        HeadlessPlayer actor,
        JsonElement request,
        Dictionary<string, HeadlessPlayer> helpers)
    {
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "friend-remove-csr":
                return await Scenarios.HelperFriendRemoveCsrAsync(helpers[Friend], Owner);

            case "friend-invite-csr":
                return await Scenarios.HelperFriendInviteCsrAsync(helpers[Friend], "CSR_Tester");

            case "friend-promote-csr-and-other-leave":
                return await Scenarios.HelperPromoteCsrAndOtherLeaveAsync(helpers[Friend], helpers[Other], Owner);

            case "friend-accept-csr":
                return await Scenarios.HelperAcceptCrewLifecycleInviteAsync(helpers[Friend], "CSR_Tester");

            default:
                throw new ArgumentException(
                    "Use step friend-remove-csr, friend-invite-csr, friend-promote-csr-and-other-leave, or friend-accept-csr.");
        }
    }
}
