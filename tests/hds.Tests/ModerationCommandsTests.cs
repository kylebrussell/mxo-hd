using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.accounts;
using hds.shared;

namespace hds.Tests;

public class ModerationParsingTests
{
    [Theory]
    [InlineData("30m", 1800)] [InlineData("30", 1800)] [InlineData("2h", 7200)] [InlineData("7d", 604800)] [InlineData("1w", 604800)]
    [InlineData("90s", 90)] [InlineData("1.5h", 5400)] [InlineData(" 10M ", 600)] [InlineData("3650d", 315360000)]
    public void Durations(string text, int seconds)
    {
        Assert.True(ModerationCommands.TryParseDuration(text, allowPermanent: false, out TimeSpan? d));
        Assert.Equal(TimeSpan.FromSeconds(seconds), d);
    }

    [Theory]
    [InlineData("")] [InlineData(null)] [InlineData("0")] [InlineData("-5m")] [InlineData("5y")] [InlineData("abc")] [InlineData("3651d")]
    [InlineData("0.1s")] [InlineData("NaNm")] [InlineData("m")]
    public void BadDurations(string? text) =>
        Assert.False(ModerationCommands.TryParseDuration(text!, allowPermanent: true, out _));

    [Theory]
    [InlineData("perm")] [InlineData("Permanent")] [InlineData("forever")]
    public void PermanentOnlyWhereAllowed(string text)
    {
        Assert.True(ModerationCommands.TryParseDuration(text, allowPermanent: true, out TimeSpan? d));
        Assert.Null(d);
        Assert.False(ModerationCommands.TryParseDuration(text, allowPermanent: false, out _));
    }

    [Theory]
    [InlineData(null, "permanently")] [InlineData(60, "for 1 minute")] [InlineData(5400, "for 90 minutes")] [InlineData(7200, "for 2 hours")]
    [InlineData(86400, "for 1 day")] [InlineData(90, "for 90 seconds")]
    public void Descriptions(int? seconds, string expected) =>
        Assert.Equal(expected, ModerationCommands.Describe(seconds.HasValue ? TimeSpan.FromSeconds(seconds.Value) : (TimeSpan?)null));

    [Theory]
    [InlineData(1, 0, true)] [InlineData(1, 1, false)] [InlineData(1, 3, false)] [InlineData(2, 1, true)] [InlineData(3, 2, true)] [InlineData(0, 0, false)]
    public void OnlyBelowYourOwnLevel(int actor, int target, bool expected) => Assert.Equal(expected, ModerationCommands.MayActOn(actor, target));

    [Fact]
    public void ModerationCommandsAreGatedAtModeratorAndGameMaster()
    {
        foreach (string c in new[] { "?kick", "?mute", "?unmute", "?announce", "?modhelp" })
        {
            Assert.Equal(GmLevel.Moderator, CommandGate.RequiredLevel(c));
            Assert.False(CommandGate.Allows(c, GmLevel.Player, devServer: false));
        }
        foreach (string c in new[] { "?ban", "?unban", "?maintenance" })
        {
            Assert.Equal(GmLevel.GameMaster, CommandGate.RequiredLevel(c));
            Assert.False(CommandGate.Allows(c, GmLevel.Moderator, devServer: false));
        }
    }

    [Fact]
    public void MaintenanceText() =>
        Assert.Equal("The server will go down for maintenance in 1 minute. Back soon.", ModerationCommands.MaintenanceText(1, "Back soon."));
}

[CollectionDefinition("ModerationEnvironment", DisableParallelization = true)]
public class ModerationEnvironmentCollection {}

/// <summary>ModerationCommands.Run against a recording store and fake online sessions.</summary>
[Collection("ModerationEnvironment")]
public class ModerationCommandsTests : IDisposable
{
    readonly Func<ModerationCommands.IModerationStore> oldStore = ModerationCommands.StoreFactory;
    readonly Func<IReadOnlyList<WorldClient>> oldOnline = ModerationCommands.OnlineClients;
    readonly Action<WorldClient, string> oldDisconnector = ModerationCommands.Disconnector;
    readonly string? oldGm = Environment.GetEnvironmentVariable("MXO_GM_CHARACTER_IDS");
    readonly FakeStore store = new();
    readonly List<WorldClient> online = new();
    readonly List<(WorldClient Client, string Notice)> disconnected = new();
    static readonly DateTime Now = new(2026, 12, 2, 12, 0, 0, DateTimeKind.Utc);

    public ModerationCommandsTests()
    {
        Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", null);
        ModerationCommands.StoreFactory = () => store;
        ModerationCommands.OnlineClients = () => online;
        ModerationCommands.Disconnector = (c, notice) => disconnected.Add((c, notice));
    }

    public void Dispose()
    {
        ModerationCommands.StoreFactory = oldStore;
        ModerationCommands.OnlineClients = oldOnline;
        ModerationCommands.Disconnector = oldDisconnector;
        Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", oldGm);
    }

    sealed class FakeStore : ModerationCommands.IModerationStore
    {
        public readonly Dictionary<string, CharacterAccount> Accounts = new(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<uint, (DateTime? Until, string Reason)> Bans = new();
        public readonly Dictionary<uint, DateTime?> Mutes = new();
        public readonly List<string> Entries = new();
        public CharacterAccount FindAccountByHandle(string handle) => Accounts.TryGetValue(handle, out var a) ? a : null!;
        public IReadOnlyList<uint> CharacterIdsOf(uint userId) => Accounts.Values.Where(a => a.UserId == userId).Select(a => a.CharId).ToList();
        public void SetBan(uint userId, DateTime? untilUtc, string reason) => Bans[userId] = (untilUtc, reason);
        public bool ClearBan(uint userId) => Bans.Remove(userId);
        public void SetMute(uint userId, DateTime? untilUtc) => Mutes[userId] = untilUtc;
        public void Log(uint gmChar, string gmName, string action, uint? targetUser, string target, DateTime? untilUtc, string reason) =>
            Entries.Add($"{gmChar}:{gmName}:{action}:{targetUser}:{target}:{untilUtc:O}:{reason}");
    }

    WorldClient Client(uint charId, string handle, int level, uint userId)
    {
        WorldClient c = MissionOpenFloorAdmissionRegressionTests.Client();
        c.playerData.setCharID(charId);
        c.playerInstance.CharacterName.setValue(Encoding.ASCII.GetBytes(handle + "\0"));
        GmAccess.PinForTesting(c, level, userId);
        store.Accounts[handle] = new CharacterAccount { UserId = userId, CharId = charId, GmLevel = level, Username = "user" + userId, Handle = handle };
        return c;
    }

    static string Queued(WorldClient client) =>
        string.Join("|", client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>().Select(m => Encoding.Latin1.GetString(m.content)));

    [Fact]
    public void KickDisconnectsTheOnlineTargetAndLogs()
    {
        WorldClient gm = Client(500, "Mod", GmLevel.Moderator, 50), target = Client(501, "Griefer", GmLevel.Player, 51);
        online.Add(gm); online.Add(target);
        Assert.Equal("Kicked Griefer.", ModerationCommands.Run(gm, "?kick", new[] { "griefer", "spamming", "chat" }, Now));
        var kicked = Assert.Single(disconnected);
        Assert.Same(target, kicked.Client);
        Assert.Equal("You have been disconnected by a GM. Reason: spamming chat", kicked.Notice);
        Assert.Equal("500:Mod:kick:51:Griefer::spamming chat", Assert.Single(store.Entries));
        Assert.Empty(store.Bans);
    }

    [Fact]
    public void KickOfflineOrUnknownChangesNothing()
    {
        WorldClient gm = Client(500, "Mod", GmLevel.Moderator, 50);
        Client(501, "Griefer", GmLevel.Player, 51);
        Assert.Equal("Griefer isn't online.", ModerationCommands.Run(gm, "?kick", new[] { "Griefer" }, Now));
        Assert.Equal("No character named Nobody.", ModerationCommands.Run(gm, "?kick", new[] { "Nobody" }, Now));
        Assert.Empty(disconnected);
        Assert.Empty(store.Entries);
    }

    [Fact]
    public void NobodyActsOnAnEqualOrHigherLevel()
    {
        WorldClient mod = Client(500, "Mod", GmLevel.Moderator, 50), other = Client(502, "OtherMod", GmLevel.Moderator, 52);
        WorldClient gm = Client(503, "Gm", GmLevel.GameMaster, 53), admin = Client(504, "Admin", GmLevel.Admin, 54);
        online.AddRange(new[] { mod, other, gm, admin });
        Assert.StartsWith("You can't use ?kick on OtherMod", ModerationCommands.Run(mod, "?kick", new[] { "OtherMod" }, Now));
        Assert.StartsWith("You can't use ?mute on Admin", ModerationCommands.Run(mod, "?mute", new[] { "Admin", "10m" }, Now));
        Assert.StartsWith("You can't use ?ban on Admin", ModerationCommands.Run(gm, "?ban", new[] { "Admin", "perm" }, Now));
        Assert.StartsWith("You can't use ?kick on Mod", ModerationCommands.Run(mod, "?kick", new[] { "Mod" }, Now));
        Assert.Empty(disconnected); Assert.Empty(store.Bans); Assert.Empty(store.Mutes); Assert.Empty(store.Entries);

        // A configured GM character (MXO_GM_CHARACTER_IDS) is a game master as a target too.
        Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", "501");
        Client(501, "Configured", GmLevel.Player, 51);
        Assert.StartsWith("You can't use ?kick on Configured", ModerationCommands.Run(mod, "?kick", new[] { "Configured" }, Now));
    }

    [Fact]
    public void TimedBanSetsUntilAndDisconnectsEveryCharacterOfTheAccount()
    {
        WorldClient gm = Client(503, "Gm", GmLevel.GameMaster, 53);
        WorldClient alt = Client(601, "Alt", GmLevel.Player, 60), main = Client(600, "Main", GmLevel.Player, 60);
        online.AddRange(new[] { gm, alt });
        Assert.Equal("Banned Main for 2 hours and disconnected them.", ModerationCommands.Run(gm, "?ban", new[] { "Main", "2h", "botting" }, Now));
        Assert.Equal(Now.AddHours(2), store.Bans[60].Until);
        Assert.Equal("botting", store.Bans[60].Reason);
        Assert.Same(alt, Assert.Single(disconnected).Client);
        Assert.Equal("Your account has been suspended for 2 hours. Reason: botting", disconnected[0].Notice);
        Assert.Equal("Unbanned Main.", ModerationCommands.Run(gm, "?unban", new[] { "Main" }, Now));
        Assert.Equal("Main wasn't banned.", ModerationCommands.Run(gm, "?unban", new[] { "Main" }, Now));
        Assert.Equal(new[] { "ban", "unban", "unban" }, store.Entries.Select(l => l.Split(':')[2]));
    }

    [Fact]
    public void PermanentBanAndUsage()
    {
        WorldClient gm = Client(503, "Gm", GmLevel.GameMaster, 53);
        Client(600, "Main", GmLevel.Player, 60);
        Assert.Equal("Banned Main permanently.", ModerationCommands.Run(gm, "?ban", new[] { "Main", "perm" }, Now));
        Assert.Null(store.Bans[60].Until);
        Assert.StartsWith("Usage: ?ban", ModerationCommands.Run(gm, "?ban", new[] { "Main" }, Now));
        Assert.StartsWith("Usage: ?ban", ModerationCommands.Run(gm, "?ban", new[] { "Main", "soon" }, Now));
    }

    [Fact]
    public void MuteBlocksChatUntilItEndsAndUnmuteLiftsIt()
    {
        WorldClient mod = Client(500, "Mod", GmLevel.Moderator, 50), target = Client(501, "Griefer", GmLevel.Player, 51);
        online.Add(mod); online.Add(target);
        Assert.Equal("Muted Griefer for 10 minutes.", ModerationCommands.Run(mod, "?mute", new[] { "Griefer", "10m", "caps" }, Now));
        Assert.Equal(Now.AddMinutes(10), store.Mutes[51]);
        Assert.Contains("You have been muted for 10 minutes by a GM. Reason: caps", Queued(target));
        Assert.Equal(Now.AddMinutes(10), GmAccess.MutedUntil(target, Now));
        Assert.Null(GmAccess.MutedUntil(target, Now.AddMinutes(10)));
        Assert.Null(GmAccess.MutedUntil(mod, Now));
        Assert.StartsWith("Usage: ?mute", ModerationCommands.Run(mod, "?mute", new[] { "Griefer", "perm" }, Now));

        Assert.Equal("Unmuted Griefer.", ModerationCommands.Run(mod, "?unmute", new[] { "Griefer" }, Now));
        Assert.Null(store.Mutes[51]);
        Assert.Null(GmAccess.MutedUntil(target, Now));
        Assert.Contains("You are no longer muted.", Queued(target));
    }

    [Fact]
    public void RefuseMutedChatTellsTheSpeaker()
    {
        WorldClient target = Client(501, "Griefer", GmLevel.Player, 51);
        Assert.False(ModerationCommands.RefuseMutedChat(target));
        GmAccess.SetMuted(target, DateTime.UtcNow.AddMinutes(5));
        Assert.True(ModerationCommands.RefuseMutedChat(target));
        Assert.Contains("You are muted for another 5 minutes.", Queued(target));
    }

    [Fact]
    public void AnnouncementsAndMaintenanceReachEveryOnlinePlayer()
    {
        WorldClient mod = Client(500, "Mod", GmLevel.Moderator, 50), a = Client(501, "A", GmLevel.Player, 51), b = Client(502, "B", GmLevel.Player, 52);
        online.AddRange(new[] { mod, a, b });
        Assert.Null(ModerationCommands.Run(mod, "?announce", new[] { "Event", "at", "Mara", "in", "5" }, Now));
        foreach (WorldClient c in online) Assert.Contains("Event at Mara in 5", Queued(c));
        Assert.Equal("Usage: ?maintenance <minutes 0-1440> [text]", ModerationCommands.Run(mod, "?maintenance", new[] { "soon" }, Now));
        WorldClient gm = Client(503, "Gm", GmLevel.GameMaster, 53);
        online.Add(gm);
        Assert.Null(ModerationCommands.Run(gm, "?maintenance", new[] { "10", "Back", "soon." }, Now));
        Assert.Contains("The server will go down for maintenance in 10 minutes. Back soon.", Queued(a));
        Assert.Equal(new[] { "announce", "maintenance" }, store.Entries.Select(l => l.Split(':')[2]));
    }

    [Fact]
    public void TheServerConsoleModeratesAsTheHost()
    {
        WorldClient admin = Client(504, "Admin", GmLevel.Admin, 54), player = Client(501, "Griefer", GmLevel.Player, 51);
        online.Add(admin); online.Add(player);
        Assert.Null(ModerationCommands.RunConsole(new[] { "reboot" }));
        Assert.Null(ModerationCommands.RunConsole(new[] { "modhelp" }));
        Assert.Null(ModerationCommands.RunConsole(System.Array.Empty<string>()));
        Assert.Equal("Kicked Admin.", ModerationCommands.RunConsole(new[] { "KICK", "admin", "maintenance" }));
        Assert.Equal("[Console] Banned Griefer for 2 hours and disconnected them.",
            ServerLifecycle.RunConsoleCommand("ban Griefer 2h botting", (_, _) => { }, () => 0));
        Assert.Equal("[Console] Done.", ServerLifecycle.RunConsoleCommand("announce Restart at noon", (_, _) => { }, () => 0));
        Assert.Contains("Restart at noon", Queued(player));
        Assert.Contains("unban <handle>", ServerLifecycle.RunConsoleCommand("help", (_, _) => { }, () => 0));
        Assert.Equal(new[] { "0:console:kick", "0:console:ban", "0:console:announce" },
            store.Entries.Select(l => string.Join(":", l.Split(':').Take(3))));
        Assert.Equal(new[] { admin, player }, disconnected.Select(d => d.Client));
    }

    [Fact]
    public void HandleIgnoresOtherCommands() =>
        Assert.False(ModerationCommands.Handle(Client(500, "Mod", GmLevel.Moderator, 50), new[] { "?gotopos", "1", "2", "3" }));
}
