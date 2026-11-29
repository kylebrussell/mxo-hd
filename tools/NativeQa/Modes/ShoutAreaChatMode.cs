using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class ShoutAreaChatMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const int FarX = 25500, FarZ = -1498;
    private const uint Owner = 110;
    private const string Friend = "QAFriend", Far = "QAFar";

    public override string Name => "shout-area-chat";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[] { $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};" },
        new[]
        {
            $"UPDATE characters SET district='slums',districtId=1,x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET district='slums',districtId=1,x={FarX},y={Y},z={FarZ},rotation=192 WHERE handle='{Far}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Slums NAV: CSR ({CsrX},{Y},{Z}), {Friend} ({FriendX},{Y},{Z}, 1.2 m away), {Far} ({FarX},{Y},{FarZ}, ~93 m away in Slums). No movement or dev commands needed.",
            $"Type an Area line (e.g. 'hello mara') then a Shout ('/shout hello slums'). Expect 28 10 00 for Area and 28 10 01 for Shout. Run {{\"actor\":\"{Friend}\",\"action\":\"chat-check\",\"step\":\"verify-both\",\"areaText\":\"hello mara\",\"shoutText\":\"hello slums\"}} and {{\"actor\":\"{Far}\",\"action\":\"chat-check\",\"step\":\"verify-shout-only\",\"areaText\":\"hello mara\",\"shoutText\":\"hello slums\"}} to confirm {Friend} got both (2e 10 00 + 2e 10 01) while {Far} got ONLY the shout (2e 10 01).",
            $"Run {{\"actor\":\"{Far}\",\"action\":\"chat-check\",\"step\":\"shout\",\"text\":\"Shout from far Slums\"}} and confirm CSR receives 2e 10 01 and displays '{Far} shouts: Shout from far Slums' (shout formatting, not ordinary area say)."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (FarX, FarZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();

        var far = await HeadlessPlayer.LoginAsync(context.Address, Far, Far);
        context.Helpers.Add(Far, far);
        await far.EnterWorldAsync();

        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, far);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveShoutAndAreaChatAsync(probe, friend, far);
        }
        return Array.Empty<byte>();
    }

    public static async Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        switch (step)
        {
            case "verify-both":
            {
                string areaText = request.GetProperty("areaText").GetString() ?? "";
                string shoutText = request.GetProperty("shoutText").GetString() ?? "";
                var lines = Scenarios.FindAreaChats(actor);
                Check.That(lines.Any(c => c.Channel == 0x10 && !c.IsShout && c.Text == areaText),
                    $"{actor.Handle} received area say (2e 10 00) '{areaText}'");
                Check.That(lines.Any(c => c.Channel == 0x10 && c.IsShout && c.Text == shoutText),
                    $"{actor.Handle} received shout (2e 10 01) '{shoutText}'");
                return new { actor = actor.Handle, area = true, shout = true };
            }
            case "verify-shout-only":
            {
                string areaText = request.GetProperty("areaText").GetString() ?? "";
                string shoutText = request.GetProperty("shoutText").GetString() ?? "";
                var lines = Scenarios.FindAreaChats(actor);
                Check.That(lines.Any(c => c.Channel == 0x10 && c.IsShout && c.Text == shoutText),
                    $"{actor.Handle} received shout (2e 10 01) '{shoutText}'");
                Check.That(!lines.Any(c => c.Text == areaText),
                    $"{actor.Handle} did NOT receive distant area say '{areaText}'");
                return new { actor = actor.Handle, area = false, shout = true };
            }
            case "shout":
            {
                string text = request.GetProperty("text").GetString() ?? "Shout from far Slums";
                actor.SendRpc(Scenarios.BuildChatRpc(0x10, true, text));
                await Task.Delay(50);
                return new { actor = actor.Handle, shouted = text };
            }
            default:
                throw new ArgumentException("Use step verify-both, verify-shout-only, or shout.");
        }
    }
}
