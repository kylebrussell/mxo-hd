using System.Collections.Generic;
using Xunit;
using static hds.RpcRateLimits;

namespace hds.Tests;

public class RpcRateLimitsTests
{
    private static Func<string, string> Env(params (string Key, string Value)[] values)
    {
        var map = new Dictionary<string, string>();
        foreach (var (key, value) in values) map[key] = value;
        return name => map.TryGetValue(name, out string v) ? v : null;
    }

    [Fact]
    public void OnlyProductionTurnsThemOnByDefault()
    {
        Assert.Equal(Mode.Off, FromEnvironment(Env()).Enforcement);
        Assert.Equal(Mode.Off, FromEnvironment(Env(("MXO_ENV", "development"))).Enforcement);
        Assert.Equal(Mode.On, FromEnvironment(Env(("MXO_ENV", "production"))).Enforcement);
        Assert.Equal(Mode.Off, FromEnvironment(Env(("MXO_ENV", "production"), ("MXO_RATE_LIMITS", "0"))).Enforcement);
        Assert.Equal(Mode.On, FromEnvironment(Env(("MXO_RATE_LIMITS", "1"))).Enforcement);
        Assert.Equal(Mode.Log, FromEnvironment(Env(("MXO_RATE_LIMITS", "log"))).Enforcement);
    }

    [Fact]
    public void LimitsAndKickAreConfigurable()
    {
        RpcRateLimits limits = FromEnvironment(Env(("MXO_RATE_LIMITS", "1"), ("MXO_RATE_CHAT", "0.5, 3"), ("MXO_RATE_MAIL", "nonsense"),
            ("MXO_RATE_KICK_DROPS", "0"), ("MXO_RATE_KICK_SECONDS", "30")));
        Assert.Equal(0.5, limits.Limits[Category.Chat].PerSecond);
        Assert.Equal(3, limits.Limits[Category.Chat].Burst);
        Assert.Equal(Defaults[Category.Mail].Burst, limits.Limits[Category.Mail].Burst); // a bad value keeps the default
        Assert.Equal(0, limits.KickDrops);
        Assert.Equal(30, limits.KickWindowSeconds);
    }

    [Fact]
    public void HeadersMapToTheirCategories()
    {
        Assert.Equal(Category.Chat, CategoryOf(0x28));
        Assert.Equal(Category.Tell, CategoryOf(0x29));
        Assert.Equal(Category.Emote, CategoryOf(0x30));
        Assert.Equal(Category.Missions, CategoryOf(0x94));
        Assert.Equal(Category.Missions, CategoryOf(0x9b));
        Assert.Equal(Category.Vendor, CategoryOf(0x10e));
        Assert.Equal(Category.Marketplace, CategoryOf(0x126));
        Assert.Equal(Category.Mail, CategoryOf(0x1e5));
        Assert.Equal(Category.Support, CategoryOf(0x1b0));
        Assert.Null(CategoryOf(0x05));   // map loaded
        Assert.Null(CategoryOf(0x1ac));  // long-string chunks of a mail body aren't counted separately
    }

    [Fact]
    public void BurstThenRefillAtTheRate()
    {
        var limits = new RpcRateLimits(Mode.On, new Dictionary<Category, Limit> { [Category.Chat] = new Limit(2, 10) }, kickDrops: 0);
        var state = new State();
        for (int i = 0; i < 10; i++) Assert.Equal(Verdict.Allow, limits.Check(state, 0x28, 100.0, out _, out _));
        Assert.Equal(Verdict.Drop, limits.Check(state, 0x28, 100.0, out Category category, out string report));
        Assert.Equal(Category.Chat, category);
        Assert.Contains("over the chat limit (2/s, burst 10): dropped 1 RPC", report);
        Assert.Equal(Verdict.Drop, limits.Check(state, 0x28, 100.2, out _, out string quiet));
        Assert.Null(quiet); // one log line per 10 s
        Assert.Equal(Verdict.Allow, limits.Check(state, 0x28, 100.7, out _, out _)); // 0.7 s at 2/s = 1.4 tokens
        // Unlimited headers and other categories are untouched.
        Assert.Equal(Verdict.Allow, limits.Check(state, 0x05, 100.7, out _, out _));
        Assert.Equal(2, state.TotalDrops);
    }

    [Fact]
    public void SustainedFloodingKicksOnceAndSteadyTypingNever()
    {
        var limits = new RpcRateLimits(Mode.On, new Dictionary<Category, Limit> { [Category.Chat] = new Limit(2, 10), [Category.Tell] = new Limit(2, 10) },
            kickDrops: 20, kickWindowSeconds: 60);
        var typist = new State();
        for (int i = 0; i < 600; i++) Assert.Equal(Verdict.Allow, limits.Check(typist, 0x28, i * 0.5, out _, out _)); // 2 lines/s for 5 min

        var flooder = new State();
        var verdicts = new List<Verdict>();
        for (int i = 0; i < 40; i++) verdicts.Add(limits.Check(flooder, 0x29, 10 + i * 0.01, out _, out _));
        Assert.Equal(10, verdicts.FindAll(v => v == Verdict.Allow).Count);
        Assert.Equal(Verdict.Kick, verdicts[29]); // the 20th drop
        Assert.Single(verdicts, v => v == Verdict.Kick);
        Assert.True(flooder.Kicked);
    }

    [Fact]
    public void DropsOutsideTheWindowDontAddUp()
    {
        var limits = new RpcRateLimits(Mode.On, new Dictionary<Category, Limit> { [Category.Chat] = new Limit(1, 1) }, kickDrops: 5, kickWindowSeconds: 10);
        var state = new State();
        // One drop every 3 s (two RPCs per 3 s against 1/s would not drop; use 3 back to back each time): 2 drops per burst.
        for (int t = 0; t < 120; t += 15)
        {
            limits.Check(state, 0x28, t, out _, out _);
            Assert.NotEqual(Verdict.Kick, limits.Check(state, 0x28, t, out _, out _));
            Assert.NotEqual(Verdict.Kick, limits.Check(state, 0x28, t, out _, out _));
        }
        Assert.False(state.Kicked);
    }

    [Fact]
    public void LogModeReportsButAllows()
    {
        var limits = new RpcRateLimits(Mode.Log, new Dictionary<Category, Limit> { [Category.Chat] = new Limit(1, 1) }, kickDrops: 1);
        var state = new State();
        Assert.Equal(Verdict.Allow, limits.Check(state, 0x28, 0, out _, out _));
        Assert.Equal(Verdict.Allow, limits.Check(state, 0x28, 0, out _, out string report));
        Assert.Contains("would drop 1 RPC", report);
        Assert.False(state.Kicked);
    }

    [Fact]
    public void OffAllowsEverything()
    {
        var limits = new RpcRateLimits(Mode.Off);
        var state = new State();
        for (int i = 0; i < 1000; i++) Assert.Equal(Verdict.Allow, limits.Check(state, 0x28, 0, out _, out _));
        Assert.Equal(0, state.TotalDrops);
    }
}
