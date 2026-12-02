using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CrewRepCapacityParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, FarX = 17120;
    private const int Y = 495, CsrZ = 2300, BackZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Other = "QAOther";
    private const string Far = "QAFar";

    public override string Name => "crew-rep-capacity-parity";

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
            Scenarios.CrewRepCapacityParitySeedSql(Owner, Friend, Other, Far),
            $"UPDATE characters SET x={FriendX},y={Y},z={CsrZ},rotation=192,cash=500 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={BackZ},rotation=0,cash=500 WHERE handle='{Other}';",
            $"UPDATE characters SET x={FarX},y={Y},z={BackZ},rotation=192,cash=500 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR (repZion=100, repMachine=0), {Friend} (repZion=15, repMachine=100 — just below 16 Zion threshold), {Other} (repZion=16 — exact Zion threshold), and {Far} (repZion=100). All four start unaffiliated.",
            $"Step 1 (Crew Create target rep refusal -> 80 85 0x0d000028): Target {Friend} in world -> open People > Crew (Create Crew window; note only Zion is enabled for CSR). Enter '{Scenarios.CrewRepParityName}', select Zion, click Create. Expect stock message 'Your target does not have enough reputation to join a crew in that organization.' and no crew created.",
            $"Step 2 (Crew Create at exact threshold repZion=16 -> succeeds): Target {Other} in world -> in People > Crew (Create Crew), enter '{Scenarios.CrewRepParityName}', select Zion, click Create. Submit {{\"actor\":\"{Other}\",\"action\":\"crew-rep-capacity-parity\",\"step\":\"other-accept-crew\"}} -> expect Crew window to open with 'CSR_Tester - C' and '{Other}' ('{Other} has joined the crew.').",
            $"Step 3 (Crew Invite target rep refusal -> 6f 02 0x0d000028): Target {Friend} in world -> click Recruit in Crew window (or right-click {Friend} > Recruit to Crew). Expect stock OK dialog '{Friend} does not have enough reputation in your organization to join your crew.' and {Friend} NOT added. Dismiss OK.",
            $"Step 4 (Eligible Crew Invite + Relog persistence): Target {Far} in world -> click Recruit in Crew window -> submit {{\"actor\":\"{Far}\",\"action\":\"crew-rep-capacity-parity\",\"step\":\"far-accept-crew\"}} -> expect '{Far} has joined the crew.' and 3 members in Crew window (CSR_Tester - C, {Other}, {Far}). Relog CSR -> open People > Crew -> confirm all 3 members persisted. 0 CRC drops."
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
            await Scenarios.ProveCrewRepCapacityParityAsync(probe, friend, other, far, context.OwnedDatabase!, resetAfter: true);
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
            case "other-accept-crew":
                return await Scenarios.HelperAcceptCrewInviteForRepParityAsync(helpers[Other], "CSR_Tester");

            case "far-accept-crew":
                return await Scenarios.HelperAcceptCrewInviteForRepParityAsync(helpers[Far], "CSR_Tester");

            default:
                throw new ArgumentException("Use step other-accept-crew or far-accept-crew.");
        }
    }
}
