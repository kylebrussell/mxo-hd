using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string TellForeignWorld = "Vector";
    public const string TellForeignBody = "Foreign tell leak";
    public const string TellLocalBody = "Local tell ok";
    public const string TellReplyBody = "Reply from QAFriend";

    public static async Task<object> RunTellParityStepAsync(HeadlessPlayer friend, string targetHandle, string step, ThrowawayDatabase db)
    {
        if (step == "verify-foreign-blocked")
        {
            await Task.Delay(300);
            bool leaked = friend.Received("2e 11").Any(r => Encoding.ASCII.GetString(r.Bytes).Contains(TellForeignBody, StringComparison.Ordinal));
            Check.That(!leaked, "Foreign-world tell must not leak to local QAFriend");
            return new { friend = friend.Handle, leaked = false };
        }
        if (step == "afk-on")
        {
            friend.SkipReceived();
            friend.SendRpc("2a 01");
            await friend.WaitForTextAsync("You are now away.");
            return new { friend = friend.Handle, afk = true };
        }
        if (step == "verify-and-reply")
        {
            bool received = friend.Received("2e 11").Any(r => Encoding.ASCII.GetString(r.Bytes).Contains(TellLocalBody, StringComparison.Ordinal));
            if (!received)
                await friend.WaitForTextAsync(TellLocalBody);
            friend.SkipReceived();
            friend.SendRpc("2a 00");
            await friend.WaitForTextAsync("You are no longer away.");
            string prefix = await BuddyAddressPrefixAsync(db);
            friend.SendRpc(BuildTellRpc(prefix + targetHandle, TellReplyBody, 0x31));
            await friend.WaitForRpcAsync("2c 31 84 00 00 8e");
            return new { friend = friend.Handle, receivedLocal = true, afkCleared = true, replied = true };
        }
        throw new ArgumentException("Use step verify-foreign-blocked, afk-on, or verify-and-reply.");
    }

    public static async Task ProveTellRecipientParityAsync(HeadlessPlayer owner, HeadlessPlayer friend, ThrowawayDatabase db)
    {
        string world = await MailFixtureWorldAsync(db);
        string[] invalidAddresses =
        {
            $"SOE+MXO+{TellForeignWorld}+{friend.Handle}",
            $"{TellForeignWorld}.{friend.Handle}",
            $"Other+MXO+{world}+{friend.Handle}",
            $"SOE+Other+{world}+{friend.Handle}",
            $"SOE+MXO+{world}+Extra+{friend.Handle}"
        };

        // 1. Foreign-world and malformed addresses return 2c <counter> 41 00 00 0e and never leak to local QAFriend.
        owner.SkipReceived();
        byte counter = 0x20;
        foreach (string addr in invalidAddresses)
        {
            owner.SendRpc(BuildTellRpc(addr, TellForeignBody, counter));
            await owner.WaitForRpcAsync($"2c {counter:x2} 41 00 00 0e");
            counter++;
        }
        await RunTellParityStepAsync(friend, owner.Handle, "verify-foreign-blocked", db);

        // 2. Put QAFriend AFK -> local case-insensitive tell delivers AND notifies sender that QAFriend is away.
        await RunTellParityStepAsync(friend, owner.Handle, "afk-on", db);
        owner.SkipReceived();
        owner.SendRpc(BuildTellRpc($"soe+mxo+{world.ToUpperInvariant()}+{friend.Handle.ToLowerInvariant()}", TellLocalBody, counter));
        await owner.WaitForTextAsync($"{friend.Handle} is away.");
        await owner.WaitForRpcAsync($"2c {counter:x2} 84 00 00 8e");

        // 3. QAFriend verifies receipt, clears AFK, and replies -> owner receives reply tell.
        owner.SkipReceived();
        await RunTellParityStepAsync(friend, owner.Handle, "verify-and-reply", db);
        await owner.WaitForTextAsync(TellReplyBody);
    }

    private static async Task TellRecipientParity(ScenarioContext context)
    {
        var owner = await context.AddPlayerAsync(new CharacterSeed("TellParityOwner"));
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120 });
        await owner.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await ProveTellRecipientParityAsync(owner, friend, context.Database);
    }
}
