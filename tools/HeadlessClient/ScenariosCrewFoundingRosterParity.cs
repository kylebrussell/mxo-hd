using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int CrewFoundingRosterOwnerX = 16900;
    public const int CrewFoundingRosterFriendX = 17120;
    public const int CrewFoundingRosterY = 495;
    public const int CrewFoundingRosterZ = 6400;
    public const string CrewFoundingRosterName = "QARosterCrew";

    private static async Task CrewFoundingRosterParity(ScenarioContext context)
    {
        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("QARosterCap")
            {
                X = CrewFoundingRosterOwnerX,
                Y = CrewFoundingRosterY,
                Z = CrewFoundingRosterZ,
                Info = 500,
                ZionReputation = 100
            },
            new CharacterSeed("QAFriend")
            {
                X = CrewFoundingRosterFriendX,
                Y = CrewFoundingRosterY,
                Z = CrewFoundingRosterZ,
                Info = 500,
                ZionReputation = 100
            });
        await context.Database.ExecuteAsync(
            $"UPDATE characters SET repZion=100,crewId=0,factionId=0 WHERE charId IN ({players[0].CharId},{players[1].CharId});");
        await ProveCrewFoundingRosterParityAsync(players[0], players[1], context.Database);
    }

    public static async Task ProveCrewFoundingRosterParityAsync(
        HeadlessPlayer founder, HeadlessPlayer friend, ThrowawayDatabase db)
    {
        founder.SkipReceived();
        friend.SkipReceived();

        founder.SendRpc(CrewCreate(CrewFoundingRosterName, friend.Handle, 1));
        await HelperAcceptCrewFoundingNamedAsync(friend, founder.Handle, CrewFoundingRosterName);

        var created = await founder.WaitForRpcAsync("80 85 ?? ?? ?? ?? 0d 00 01 00 00 00 00");
        uint crewId = BitConverter.ToUInt32(created.Bytes, 2);
        Check.That(crewId != 0, "Crew creation returns non-zero crewId in 80 85");
        Check.That(created.Bytes.Skip(13).SequenceEqual(Sized(CrewFoundingRosterName)),
            "80 85 echoes the created crew name");

        var joined = await founder.WaitForRpcAsync($"70 02 {Le(friend.CharId)} 09 00 00");
        Check.That(joined.Bytes.Skip(9).SequenceEqual(Sized(friend.Handle)),
            "Founder receives 70 02 JoinedGroup for the joining invitee");

        await friend.WaitForRpcAsync($"80 86 {Le(friend.CharId)} {Le(crewId)}");

        // Give any extra queued packets a short window to arrive, then prove zero 80 86 reached the founder.
        founder.SendChat("crew roster check", ChatCrew);
        var heard = await friend.WaitForTextAsync("crew roster check");
        Check.Equal(ChatCrew, heard.Bytes[1], "Crew chat works immediately after founding");

        Check.Equal(0, founder.Received($"80 86 {Le(founder.CharId)} {Le(crewId)}").Count,
            "Founder receives zero 80 86 packets after 80 85 so stock ViewCrew never duplicates the captain row");
        Check.Equal(1, founder.Received($"70 02 {Le(friend.CharId)} 09 00 00").Count,
            "Founder receives exactly one 70 02 join notification for the invitee");
        Check.Equal(2L, await db.LongAsync(
            $"SELECT COUNT(*) FROM crew_members WHERE crew_id={crewId}"),
            "Database stores exactly two crew_members rows");
    }
}
