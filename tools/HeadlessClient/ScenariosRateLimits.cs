using System.Text;

namespace HeadlessClient;

/// <summary>
/// docs/HOSTING.md "Chat and RPC rate limits": with the limits on (MXO_RATE_LIMITS=1, the production default), steady
/// chat goes through untouched, a flood is cut to the burst, and a connection that keeps flooding is disconnected.
/// </summary>
public static partial class Scenarios
{
    // A property, not a field: the scenario list (Scenarios.cs) reads it during static initialisation.
    private static IReadOnlyDictionary<string, string> RateLimitsOn => new Dictionary<string, string>(StillNpcs)
    {
        ["MXO_RATE_LIMITS"] = "1",
        ["MXO_RATE_CHAT"] = "2,10",
        ["MXO_RATE_KICK_DROPS"] = "40",
        ["MXO_RATE_KICK_SECONDS"] = "60",
    };

    private static int CountLines(HeadlessPlayer listener, string prefix) =>
        FindAreaChats(listener).Count(c => c.Text.StartsWith(prefix, StringComparison.Ordinal));

    private static async Task RateLimitChatFlood(ScenarioContext context)
    {
        var flooder = await context.AddPlayerAsync(new CharacterSeed("RateFlooder") { DistrictId = 1, District = "slums", X = 17000, Y = 495, Z = 2300 });
        var listener = await context.AddPlayerAsync(new CharacterSeed("RateListener") { DistrictId = 1, District = "slums", X = 17120, Y = 495, Z = 2300 });
        await flooder.EnterWorldAsync();
        await listener.EnterWorldAsync();

        // 1. Steady chat, one line a second (faster than anyone types for long): every line arrives.
        for (int i = 1; i <= 6; i++)
        {
            flooder.SendRpc(BuildChatRpc(0x10, false, "steady " + i));
            await Task.Delay(1000);
        }
        await listener.WaitForRpcAsync(r => TryParseAreaChat(r.Bytes, out var c) && c.Text == "steady 6", "the sixth steady line arrives");
        Check.Equal(6, CountLines(listener, "steady "), "all 6 steady lines arrived");

        // 2. A flood of 30 lines at once: the burst (10) gets through, the rest (20 drops, under the kick threshold) is dropped.
        for (int i = 1; i <= 30; i++) flooder.SendRpc(BuildChatRpc(0x10, false, "flood " + i));
        await listener.WaitForRpcAsync(r => TryParseAreaChat(r.Bytes, out var c) && c.Text == "flood 1", "the flood's first line arrives");
        await Task.Delay(4000);
        int flooded = CountLines(listener, "flood ");
        Console.WriteLine($"  flood: {flooded} of 30 lines reached the listener");
        Check.That(flooded >= 10 && flooded <= 14, $"a 30-line flood is cut to about the burst of 10 (got {flooded})");

        // 3. After a pause the bucket has refilled: chat works again for the same player.
        await Task.Delay(5500);
        flooder.SendRpc(BuildChatRpc(0x10, false, "after the pause"));
        await listener.WaitForRpcAsync(r => TryParseAreaChat(r.Bytes, out var c) && c.Text == "after the pause", "chat works again after a pause");

        // 4. Keep flooding: 40 drops within a minute disconnect the connection, with a notice.
        for (int i = 1; i <= 80; i++) flooder.SendRpc(BuildChatRpc(0x10, false, "again " + i));
        await flooder.WaitForRpcAsync(r => Encoding.Latin1.GetString(r.Bytes).Contains("disconnected for flooding", StringComparison.Ordinal),
            "the flooder is told it was disconnected for flooding", TimeSpan.FromSeconds(20));
        int again = CountLines(listener, "again ");
        Check.That(again <= 14, $"the second flood was cut too (got {again})");

        // 5. The listener is unaffected and still talks.
        listener.SendRpc(BuildChatRpc(0x10, false, "listener still here"));
        listener.SendRpc("81 54");
        await listener.WaitForRpcAsync(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x54, "the listener's session still answers (81 54)");
    }
}
