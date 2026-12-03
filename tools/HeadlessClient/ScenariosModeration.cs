namespace HeadlessClient;

public static partial class Scenarios
{
    private static async Task<HeadlessPlayer> RetryLoginAsync(ScenarioContext context, string username, string handle)
    {
        for (int attempt = 1; ; attempt++)
        {
            try
            {
                return await HeadlessPlayer.LoginAsync(context.Server.Address, username, handle);
            }
            catch (Exception) when (attempt < 10)
            {
                await Task.Delay(1000);
            }
        }
    }

    private static async Task<bool> LoginRefusedAsync(ScenarioContext context, string username, string handle)
    {
        try
        {
            using HeadlessPlayer again = await HeadlessPlayer.LoginAsync(context.Server.Address, username, handle);
            return false;
        }
        catch (InvalidOperationException e) when (e.Message.Contains("refused"))
        {
            return true;
        }
    }

    /// <summary>
    /// docs/GM-COMMANDS.md "Moderation", production gate: a game master mutes a second headless player (their area
    /// chat stops and they're told for how long), unmutes them, kicks them (session ended at once, offline in the
    /// database, a fresh login works), bans them for an hour (disconnected, logins refused), lets the ban expire
    /// (login works), bans for good and unbans; an announcement reaches everyone; a plain player can't use any of it.
    /// Every action is in moderation_log.
    /// </summary>
    private static async Task ModerationKickBanMute(ScenarioContext context)
    {
        var gm = await context.AddPlayerAsync(new CharacterSeed("ModGm") { X = 17000, Y = 495, Z = 2300, Organization = 1 });
        var target = await context.AddPlayerAsync(new CharacterSeed("ModTarget") { X = 17050, Y = 495, Z = 2300, Organization = 1 });
        var observer = await context.AddPlayerAsync(new CharacterSeed("ModWatcher") { X = 17100, Y = 495, Z = 2300, Organization = 1 });
        await context.Database.ExecuteAsync($"UPDATE users SET gm_level=2 WHERE userId={gm.CharId}");
        await gm.EnterWorldAsync();
        await target.EnterWorldAsync();
        await observer.EnterWorldAsync();
        string targetUser = "user" + target.CharId;

        // 0. A plain player can't moderate.
        target.SkipReceived();
        target.SendChat("?kick ModGm");
        await target.WaitForTextAsync("You can't use ?kick.", TimeSpan.FromSeconds(10));

        // 1. Mute: the target's area chat stops, and they're told why and for how long.
        gm.SkipReceived(); target.SkipReceived();
        gm.SendChat("?mute ModTarget 10m spamming");
        await gm.WaitForTextAsync("Muted ModTarget for 10 minutes.", TimeSpan.FromSeconds(10));
        await target.WaitForTextAsync("You have been muted for 10 minutes by a GM. Reason: spamming", TimeSpan.FromSeconds(10));
        target.SendChat("MutedAreaLine");
        await target.WaitForTextAsync("You are muted for another 10 minutes.", TimeSpan.FromSeconds(10));
        await Task.Delay(1500);
        Check.That(!Saw(observer, "MutedAreaLine") && !Saw(gm, "MutedAreaLine"), "Muted area chat reached nobody");
        Check.That(await context.Database.LongAsync($"SELECT mute_until > UTC_TIMESTAMP() FROM users WHERE userId={target.CharId}") == 1,
            "users.mute_until is in the future");

        gm.SendChat("?unmute ModTarget");
        await target.WaitForTextAsync("You are no longer muted.", TimeSpan.FromSeconds(10));
        target.SendChat("UnmutedAreaLine");
        await observer.WaitForTextAsync("UnmutedAreaLine", TimeSpan.FromSeconds(10));

        // 2. Kick: the session ends at once and the character is offline; a fresh login works (a kick isn't a ban).
        target.SkipReceived();
        gm.SendChat("?kick ModTarget rude");
        await target.WaitForTextAsync("You have been disconnected by a GM. Reason: rude", TimeSpan.FromSeconds(10));
        await gm.WaitForTextAsync("Kicked ModTarget.", TimeSpan.FromSeconds(10));
        long online = 1;
        for (int i = 0; i < 40 && online != 0; i++)
        {
            await Task.Delay(250);
            online = await context.Database.LongAsync($"SELECT is_online FROM characters WHERE charId={target.CharId}");
        }
        Check.Equal(0L, online, "Kicked character is offline");
        target.Dispose();
        HeadlessPlayer back = await RetryLoginAsync(context, targetUser, "ModTarget");
        await back.EnterWorldAsync();

        // 3. Timed ban: disconnected now, refused at login, and the login works again once the ban has expired.
        back.SkipReceived();
        gm.SendChat("?ban ModTarget 1h botting");
        await back.WaitForTextAsync("Your account has been suspended for 1 hour. Reason: botting", TimeSpan.FromSeconds(10));
        await gm.WaitForTextAsync("Banned ModTarget for 1 hour and disconnected them.", TimeSpan.FromSeconds(10));
        back.Dispose();
        Check.Equal(1L, await context.Database.LongAsync($"SELECT account_status FROM users WHERE userId={target.CharId}"), "Ban sets account_status 1");
        Check.That(await context.Database.LongAsync($"SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), ban_until) FROM users WHERE userId={target.CharId}") >= 58,
            "ban_until is an hour away");
        Check.That(await LoginRefusedAsync(context, targetUser, "ModTarget"), "Banned account's login is refused");

        await context.Database.ExecuteAsync($"UPDATE users SET ban_until=UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE userId={target.CharId}");
        using (HeadlessPlayer expired = await RetryLoginAsync(context, targetUser, "ModTarget"))
        {
            Check.Equal("ModTarget", expired.Handle, "An expired ban no longer refuses the login");
        }

        // 4. Permanent ban, then unban.
        gm.SendChat("?ban ModTarget perm");
        await gm.WaitForTextAsync("Banned ModTarget permanently", TimeSpan.FromSeconds(10));
        Check.That(await LoginRefusedAsync(context, targetUser, "ModTarget"), "Permanently banned account's login is refused");
        gm.SendChat("?unban ModTarget");
        await gm.WaitForTextAsync("Unbanned ModTarget.", TimeSpan.FromSeconds(10));
        using HeadlessPlayer unbanned = await RetryLoginAsync(context, targetUser, "ModTarget");
        await unbanned.EnterWorldAsync();

        // 5. Announcement to everyone online.
        gm.SendChat("?announce ModerationAnnouncement in Mara");
        await observer.WaitForTextAsync("ModerationAnnouncement in Mara", TimeSpan.FromSeconds(10));
        await unbanned.WaitForTextAsync("ModerationAnnouncement in Mara", TimeSpan.FromSeconds(10));

        // 6. The host's console (stdin) moderates too, as "console": it can kick even the game master.
        context.Server.SendConsoleCommand("kick ModGm console test");
        await gm.WaitForTextAsync("You have been disconnected by a GM. Reason: console test", TimeSpan.FromSeconds(10));
        await gm.WaitUntilAsync(() => context.Server.FullOutput().Contains("[MOD] console (char 0) kicked ModGm"),
            "Console kick is logged", TimeSpan.FromSeconds(10));
        Check.Equal(1L, await context.Database.LongAsync("SELECT COUNT(*) FROM moderation_log WHERE gm_name='console' AND action='kick'"),
            "Console kick is in moderation_log");

        Check.Equal("mute,unmute,kick,ban,ban,unban,announce",
            (await context.Database.ScalarAsync($"SELECT GROUP_CONCAT(action ORDER BY id) FROM moderation_log WHERE gm_char={gm.CharId}")).Trim(),
            "Every action is in moderation_log");
        Check.That(context.Server.FullOutput().Contains("[MOD] ModGm (char " + gm.CharId + ") banned ModTarget"), "Server log names the GM and target");
        Console.WriteLine("  moderation: mute/unmute, kick (offline, relog), 1h ban (refused, expiry), perm ban + unban, announce, console kick of the GM; all logged");
    }
}
