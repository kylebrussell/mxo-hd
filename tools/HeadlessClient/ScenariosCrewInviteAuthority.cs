namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint CrewInviteAuthCrewId = 9201;
    public const string CrewInviteAuthName = "QAAuthCrew";

    public static string CrewInviteAuthSeedSql(string captainHandle) => $"""
        INSERT INTO crews(id,crew_name,master_player_handle,money,org,faction_id,faction_rank,created_at,deleted_at)
        VALUES({CrewInviteAuthCrewId},'{CrewInviteAuthName}','{captainHandle}',0,1,0,0,NOW(),NULL);
        """;

    private static string SizedHex(string value)
    {
        byte[] bytes = System.Text.Encoding.ASCII.GetBytes(value);
        return $"{Le((ushort)(bytes.Length + 1))} {WireFormat.ToHex(bytes)} 00";
    }

    private static string BuildCrewInviteRpc(string targetHandle, string crewName = CrewInviteAuthName)
    {
        ushort nameOffset = (ushort)(6 + 2 + targetHandle.Length + 1);
        return $"6e 02 06 00 {Le(nameOffset)} {SizedHex(targetHandle)} {SizedHex(crewName)}";
    }

    private static string BuildCrewAcceptRpc(string inviterHandle) =>
        $"6f 02 08 00 00 00 00 00 {SizedHex(inviterHandle)}";

    public static async Task<object> HelperPlainMemberCrewInviteAsync(HeadlessPlayer plainMember, string targetHandle)
    {
        plainMember.SkipReceived();
        plainMember.SendRpc(BuildCrewInviteRpc(targetHandle));
        await plainMember.WaitForRpcAsync("6f 02 08 00 01 00 00 00");
        await plainMember.WaitForTextAsync("Only the crew captain or first mate can invite new members.");
        return new { actor = plainMember.Handle, target = targetHandle, refused = true };
    }

    public static async Task<object> HelperPromoteAndInviteAsync(HeadlessPlayer captain, HeadlessPlayer member, string targetHandle)
    {
        member.SkipReceived();
        captain.SendRpc($"80 87 {Le(member.CharId)}");
        await member.WaitForRpcAsync($"80 87 {Le(member.CharId)}");

        member.SkipReceived();
        member.SendRpc(BuildCrewInviteRpc(targetHandle));
        return new { captain = captain.Handle, firstMate = member.Handle, target = targetHandle, invited = true };
    }

    public static async Task ProveCrewInviteAuthorityAsync(HeadlessPlayer target, HeadlessPlayer captain, HeadlessPlayer member, ThrowawayDatabase db)
    {
        // 1. Plain crew member tries 6e 02 -> refused (6f 02 status 1 + broadcast), ZERO 80 88 popup on target.
        int invitesBefore = target.Received("80 88").Count;
        await HelperPlainMemberCrewInviteAsync(member, target.Handle);
        await Task.Delay(250);
        Check.Equal(invitesBefore, target.Received("80 88").Count, "Plain crew member cannot send 80 88 invite popup");

        // 2. Captain tries inviting foreign-world handle -> refused with CrewInvalidCharacterName (0x0d000021), ZERO popup.
        captain.SkipReceived();
        captain.SendRpc(BuildCrewInviteRpc("OtherWorld." + target.Handle));
        await captain.WaitForRpcAsync("6f 02 08 00 21 00 00 0d");
        await Task.Delay(200);
        Check.Equal(invitesBefore, target.Received("80 88").Count, "Foreign-world crew invite sends no 80 88 popup");

        // 3. Demotion race: promote member to First Mate -> invite target (80 88 arrives) -> demote member BEFORE target accepts ->
        //    target accepts -> DB AdmitCrewMember atomically refuses and target remains unaffiliated.
        target.SkipReceived();
        await HelperPromoteAndInviteAsync(captain, member, target.Handle);
        await target.WaitForRpcAsync("80 88");

        member.SkipReceived();
        captain.SendRpc("80 87 00 00 00 00");
        await member.WaitForRpcAsync("80 87 00 00 00 00");

        target.SkipReceived();
        target.SendRpc(BuildCrewAcceptRpc(member.Handle));
        await target.WaitForTextAsync("Your affiliations were kept.");
        Check.Equal(0L, await db.LongAsync($"SELECT crewId FROM characters WHERE charId={target.CharId}"),
            "Demoted First Mate's pending invite cannot admit target into crew");

        // 4. Re-promote member to First Mate -> invite target -> target accepts -> joins QAAuthCrew!
        target.SkipReceived();
        await HelperPromoteAndInviteAsync(captain, member, target.Handle);
        await target.WaitForRpcAsync("80 88");

        target.SkipReceived();
        target.SendRpc(BuildCrewAcceptRpc(member.Handle));
        await target.WaitForRpcAsync($"80 86 {Le(target.CharId)} {Le(CrewInviteAuthCrewId)}");
        Check.Equal((long)CrewInviteAuthCrewId, await db.LongAsync($"SELECT crewId FROM characters WHERE charId={target.CharId}"),
            "Authorized First Mate's invite admits target into QAAuthCrew");
        Check.Equal(0, target.World.Problems.Count, "Target framing clean");
        Check.Equal(0, captain.World.Problems.Count, "Captain framing clean");
        Check.Equal(0, member.World.Problems.Count, "Member framing clean");
    }

    private static async Task CrewInviteAuthority(ScenarioContext context)
    {
        await context.Database.ExecuteAsync(CrewInviteAuthSeedSql("QAFriend"));
        var captain = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, CrewId = (int)CrewInviteAuthCrewId, ZionReputation = 100 });
        var member = await context.AddPlayerAsync(new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420, CrewId = (int)CrewInviteAuthCrewId, ZionReputation = 100 });
        var target = await context.AddPlayerAsync(new CharacterSeed("CrewAuthTarget") { X = 17000, Y = 495, Z = 2300, ZionReputation = 100 });
        await context.Database.ExecuteAsync($"""
            INSERT INTO crew_members(crew_id,char_id,is_captain,is_first_mate,created_at) VALUES
                ({CrewInviteAuthCrewId},{captain.CharId},1,0,NOW()),
                ({CrewInviteAuthCrewId},{member.CharId},0,0,NOW());
            """);
        await captain.EnterWorldAsync();
        await member.EnterWorldAsync();
        await target.EnterWorldAsync();
        await ProveCrewInviteAuthorityAsync(target, captain, member, context.Database);
    }
}
