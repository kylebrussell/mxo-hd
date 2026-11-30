using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class ChatChannelParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, OtherX = 17000, Y = 495, Z = 2300, OtherZ = 2420;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";
    private const string Outsider = "QAOther";

    public override string Name => "chat-channel-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};"
        },
        new[]
        {
            Scenarios.ChatChannelParitySeedSql("CSR_Tester", Friend, Outsider),
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';",
            $"UPDATE characters SET x={OtherX},y={Y},z={OtherZ},rotation=128 WHERE handle='{Outsider}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) and {Friend} ({FriendX},{Y},{Z}) share {Scenarios.ChatParityCrewName}/{Scenarios.ChatParityFactionName}; {Outsider} ({OtherX},{Y},{OtherZ}) is unaffiliated.",
            $"Step 1 (stock /e, /c, /f): On CSR type '/e {Scenarios.ChatParityEmoteLine}', '/c {Scenarios.ChatParityCrewLine}', and '/f {Scenarios.ChatParityFactionLine}'.",
            $"Step 2 (spoofed channel & 0x14 leak probe): Submit {{\"actor\":\"{Outsider}\",\"action\":\"chat-parity\",\"step\":\"probe-spoofed\"}} -> {Outsider} sends spoofed 28 17 MODAL, 28 07 SYSTEM, 28 c7 BROADCAST, unaffiliated 28 14 Faction Broadcast, shouted 28 20 01 emote, and legit say '{Scenarios.ChatParityLegitSay}'. Confirm ZERO popups or SPOOFED lines on CSR and confirm '{Scenarios.ChatParityLegitSay}' arrives cleanly.",
            $"Step 3 (group verify & reply): Submit {{\"actor\":\"{Friend}\",\"action\":\"chat-parity\",\"step\":\"verify-and-reply\"}} -> confirms {Friend} saw CSR's /e, /c, and /f lines and replies '{Scenarios.ChatParityCrewReply}' (crew) + '{Scenarios.ChatParityFactionReply}' (faction); confirm CSR receives both in chat, 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (OtherX, OtherZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();

        var outsider = await HeadlessPlayer.LoginAsync(context.Address, Outsider, Outsider);
        context.Helpers.Add(Outsider, outsider);
        await outsider.EnterWorldAsync();

        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, outsider);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveChatChannelParityAsync(probe, friend, outsider);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "probe-spoofed" when actor.Handle == Outsider => Scenarios.HelperProbeSpoofedChatAsync(actor),
            "verify-and-reply" when actor.Handle == Friend => Scenarios.HelperVerifyAndReplyGroupChatAsync(actor),
            _ => throw new ArgumentException($"Use {Outsider} with probe-spoofed or {Friend} with verify-and-reply.")
        };
    }
}
