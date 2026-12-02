using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int IgnoreCleanOwnerX = 17000;
    public const int IgnoreCleanFriendX = 17120;
    public const int IgnoreCleanY = 495;
    public const int IgnoreCleanZ = 6400;
    public const string IgnoreCleanCrewName = "QAIgnoreCleanupCrew";

    public static async Task<object> HelperSendDuelAndCrewInviteAsync(HeadlessPlayer sender, string targetHandle)
    {
        sender.SkipReceived();
        uint handle = await RemoteHandleOfAsync(sender, targetHandle);
        sender.SendRpc(BuildDuelChallengeRpc(handle));
        await sender.WaitForRpcAsync("54");
        sender.SendRpc(BuildCrewCreateRpc(targetHandle, IgnoreCleanCrewName));
        return new { sender = sender.Handle, duelSent = true, crewCreateSent = true };
    }

    public static async Task<object> HelperVerifyIgnoredDeclinesAsync(HeadlessPlayer sender)
    {
        await sender.WaitForRpcAsync("53 00 01");
        var crewDeclined = await sender.WaitForRpcAsync("80 85 00 00 00 00 0d 00 01 1e 00 00 0d");
        Check.That(crewDeclined.Bytes.Length >= 13, "Sender received 80 85 CrewCreateDeclined when target ignored them");
        return new { sender = sender.Handle, duelDeclined = true, crewDeclined = true };
    }

    public static async Task ProveIgnoreInteractionCleanupParityAsync(
        HeadlessPlayer owner, HeadlessPlayer friend, ThrowawayDatabase db)
    {
        string prefix = await BuddyAddressPrefixAsync(db);

        // 1. Active Secure Trade + /ignore -> trade aborts immediately on both sides with StatusCancelled on ignorer.
        owner.SkipReceived();
        friend.SkipReceived();
        await HelperOpenTradeAsync(friend, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        friend.SkipReceived();
        owner.SendRpc(BuildIgnoreEditRpc(0xe0, prefix + friend.Handle));
        await owner.WaitForRpcAsync("80 e1");
        await owner.WaitForTextAsync($"Trade cancelled: you ignored {friend.Handle}.");
        await owner.WaitForRpcAsync("81 87 1b 00 00 8e");
        await friend.WaitForRpcAsync("81 87 23 00 00 0e");

        // Un-ignore -> prepare Step 2.
        owner.SkipReceived();
        owner.SendRpc(BuildIgnoreEditRpc(0xe2, prefix + friend.Handle));
        await owner.WaitForRpcAsync("80 e3");

        // 2. Pending Duel Challenge + Pending Crew Creation Invite + /ignore -> both declined immediately on sender.
        owner.SkipReceived();
        await HelperSendDuelAndCrewInviteAsync(friend, owner.Handle);
        await owner.WaitForRpcAsync("51");
        await owner.WaitForRpcAsync("80 88 07 00");

        owner.SkipReceived();
        owner.SendRpc(BuildIgnoreEditRpc(0xe0, prefix + friend.Handle));
        await owner.WaitForRpcAsync("80 e1");
        await HelperVerifyIgnoredDeclinesAsync(friend);

        // 3. Control: un-ignore -> trade opens cleanly again and cancels cleanly.
        owner.SkipReceived();
        owner.SendRpc(BuildIgnoreEditRpc(0xe2, prefix + friend.Handle));
        await owner.WaitForRpcAsync("80 e3");

        owner.SkipReceived();
        await HelperOpenTradeAsync(friend, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");
        await HelperCancelTradeAsync(friend);
        await owner.WaitForRpcAsync("81 87");
    }

    private static async Task IgnoreInteractionCleanupParity(ScenarioContext context)
    {
        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("IgnCleanCsr")
            {
                X = IgnoreCleanOwnerX, Y = IgnoreCleanY, Z = IgnoreCleanZ, Info = 500, ZionReputation = 100
            },
            new CharacterSeed("QAFriend")
            {
                X = IgnoreCleanFriendX, Y = IgnoreCleanY, Z = IgnoreCleanZ, Info = 500, ZionReputation = 100
            });
        await context.Database.ExecuteAsync($"""
            CREATE TABLE IF NOT EXISTS ignorelist (
                charId INT UNSIGNED NOT NULL,
                handle VARCHAR(64) NOT NULL,
                PRIMARY KEY (charId, handle)
            ) ENGINE=InnoDB DEFAULT CHARSET=latin1;
            DELETE FROM ignorelist WHERE charId IN ({players[0].CharId},{players[1].CharId});
            UPDATE characters SET crewId=0,factionId=0,repZion=100 WHERE charId IN ({players[0].CharId},{players[1].CharId});
            """);
        await ProveIgnoreInteractionCleanupParityAsync(players[0], players[1], context.Database);
    }
}
