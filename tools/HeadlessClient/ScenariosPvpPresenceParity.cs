using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task<object> HelperChallengeDuelForPresenceAsync(HeadlessPlayer friend, string targetHandle)
    {
        var view = await friend.WaitForViewNamedAsync(targetHandle);
        uint handle = ((uint)view.SpawnId << 16) | view.ViewId;
        friend.SkipReceived();
        friend.SendRpc($"50 {Le(handle)}");
        return new { actor = friend.Handle, target = targetHandle, challenged = true };
    }

    public static async Task<object> HelperEndDuelAndCheckPresenceAsync(HeadlessPlayer friend)
    {
        // Move 75 m east (> 60 m SeparationMetres) to end the active duel cleanly, then return.
        friend.SkipReceived();
        SendClientPosition(friend, 24620f, 495f, 2300f);
        await friend.WaitForRpcAsync("56");
        SendClientPosition(friend, 17120f, 495f, 2300f);
        friend.SendRpc("81 54");
        await friend.WaitForRpcAsync("81 54");
        return new { actor = friend.Handle, duelEnded = true };
    }

    public static async Task ProvePvpPresenceParityAsync(HeadlessPlayer csr, HeadlessPlayer friend)
    {
        var friendViewOnCsr = await csr.WaitForViewNamedAsync(friend.Handle);
        var csrViewOnFriend = await friend.WaitForViewNamedAsync(csr.Handle);

        // 1. /pvp toggle on and off below safe level (level 10 <= 15) updates own view and watcher view.
        csr.SkipReceived();
        friend.SkipReceived();
        csr.SendRpc("81 9e");
        await csr.WaitForViewUpdateAsync(2, "02 80 80 80 80 80 80 01 00 00 00 01", TimeSpan.FromSeconds(10));
        await friend.WaitForViewUpdateAsync(csrViewOnFriend.ViewId, "02 80 80 80 80 04 00 00 00 01", TimeSpan.FromSeconds(10));

        csr.SkipReceived();
        friend.SkipReceived();
        csr.SendRpc("81 9e");
        await csr.WaitForViewUpdateAsync(2, "02 80 80 80 80 80 80 01 00 00 00 00", TimeSpan.FromSeconds(10));
        await friend.WaitForViewUpdateAsync(csrViewOnFriend.ViewId, "02 80 80 80 80 04 00 00 00 00", TimeSpan.FromSeconds(10));

        // 2. Start duel -> during active duel, /pvp and /stuck are both refused cleanly (0 80 fd exit prompts).
        csr.SkipReceived();
        await HelperChallengeDuelForPresenceAsync(friend, csr.Handle);
        await csr.WaitForRpcAsync("51");
        uint friendHandle = ((uint)friendViewOnCsr.SpawnId << 16) | friendViewOnCsr.ViewId;
        csr.SendRpc($"52 {Le(friendHandle)} 01 00");
        await csr.WaitForRpcAsync("55");

        csr.SkipReceived();
        int exitsBefore = csr.Received("80 fd").Count;
        csr.SendRpc("81 9e");
        await csr.WaitForTextAsync("You can't change your PvP flag during a fight.");
        csr.SendRpc("81 55");
        await csr.WaitForTextAsync("You cannot use /stuck while in combat.");
        csr.SendRpc("81 54");
        await csr.WaitForRpcAsync("81 54");
        Check.Equal(exitsBefore, csr.Received("80 fd").Count, "/stuck during active duel must not emit 80 fd Loading Area exit");

        // 3. End duel cleanly by separation -> /afk on/off and /whereami work cleanly.
        csr.SkipReceived();
        await HelperEndDuelAndCheckPresenceAsync(friend);
        await csr.WaitForRpcAsync("56");

        csr.SkipReceived();
        csr.SendRpc("2a 01");
        await csr.WaitForTextAsync("You are now away.");
        csr.SendRpc("2a 00");
        await csr.WaitForTextAsync("You are no longer away.");

        csr.SkipReceived();
        csr.SendRpc("81 54");
        await csr.WaitForRpcAsync("81 54");

        Check.Equal(0, csr.World.Problems.Count + friend.World.Problems.Count,
            "No protocol problems in PvP/presence parity");
    }

    private static async Task PvpPresenceParity(ScenarioContext context)
    {
        var csr = await context.AddPlayerAsync(new CharacterSeed("PvpPresCsr")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Level = 10,
            Experience = (int)PlayerProgression.ExperienceForLevel(10)
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = 17120,
            Y = 495,
            Z = 2300,
            Level = 10,
            Experience = (int)PlayerProgression.ExperienceForLevel(10)
        });
        await csr.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await ProvePvpPresenceParityAsync(csr, friend);
    }
}
