using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CrewInviteAuthorityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, Y = 495, Z = 2300, OtherZ = 2420;
    private const uint Owner = 110;
    private const string Captain = "QAFriend";
    private const string PlainMember = "QAOther";

    public override string Name => "crew-invite-authority";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,crewId=0,factionId=0,repZion=100 WHERE charId={Owner};"
        },
        new[]
        {
            Scenarios.CrewInviteAuthSeedSql(Captain),
            $"""
            UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,crewId={Scenarios.CrewInviteAuthCrewId},factionId=0 WHERE handle='{Captain}';
            UPDATE characters SET x={OtherX},y={Y},z={OtherZ},rotation=128,crewId={Scenarios.CrewInviteAuthCrewId},factionId=0 WHERE handle='{PlainMember}';
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
                SELECT crewId,charId,1,0,NOW() FROM characters WHERE handle='{Captain}';
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at)
                SELECT crewId,charId,0,0,NOW() FROM characters WHERE handle='{PlainMember}';
            """
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: unaffiliated CSR ({CsrX},{Y},{Z}), Captain {Captain} ({FriendX},{Y},{Z}) and plain member {PlainMember} ({OtherX},{Y},{OtherZ}) in {Scenarios.CrewInviteAuthName}.",
            $"Submit {{\"actor\":\"{PlainMember}\",\"action\":\"crew-invite-auth\",\"step\":\"plain-member-invite\"}} -> plain member {PlainMember} tries 6e 02; helper confirms 6f 02 refusal + notice, and confirm ZERO Crew Invitation popup appears on CSR.",
            $"Submit {{\"actor\":\"{Captain}\",\"action\":\"crew-invite-auth\",\"step\":\"promote-and-invite\"}} -> Captain {Captain} promotes {PlainMember} to First Mate (80 87) and {PlainMember} invites CSR (6e 02) -> confirm CSR receives the stock Crew Invitation popup (80 88) for {Scenarios.CrewInviteAuthName}.",
            $"Click Accept on CSR's Crew Invitation popup -> confirm CSR joins {Scenarios.CrewInviteAuthName} (80 86) and Crew window shows {Captain} as Captain, {PlainMember} as First Mate, and CSR as member."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (OtherX, OtherZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var captain = await HeadlessPlayer.LoginAsync(context.Address, Captain, Captain);
        context.Helpers.Add(Captain, captain);
        await captain.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, captain);

        var member = await HeadlessPlayer.LoginAsync(context.Address, PlainMember, PlainMember);
        context.Helpers.Add(PlainMember, member);
        await member.EnterWorldAsync();

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveCrewInviteAuthorityAsync(probe, captain, member, context.OwnedDatabase!);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request, Dictionary<string, HeadlessPlayer> helpers)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "plain-member-invite" when actor.Handle == PlainMember =>
                Scenarios.HelperPlainMemberCrewInviteAsync(actor, "CSR_Tester"),
            "promote-and-invite" when actor.Handle == Captain =>
                Scenarios.HelperPromoteAndInviteAsync(actor, helpers[PlainMember], "CSR_Tester"),
            _ => throw new ArgumentException($"Use {PlainMember} for plain-member-invite or {Captain} for promote-and-invite.")
        };
    }
}
