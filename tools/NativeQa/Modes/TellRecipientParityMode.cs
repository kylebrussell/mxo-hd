using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class TellRecipientParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "tell-recipient-parity";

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
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {Friend} ({FriendX},{Y},{Z}). No movement or dev commands needed.",
            $"Type /tell {Scenarios.TellForeignWorld}.{Friend} {Scenarios.TellForeignBody} -> expect 2c .. 41 00 00 0e refusal (unknown player). Submit {{\"actor\":\"{Friend}\",\"action\":\"tell-parity\",\"step\":\"verify-foreign-blocked\"}} -> confirms local {Friend} received zero tells.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"tell-parity\",\"step\":\"afk-on\"}} -> {Friend} goes AFK. Type /tell qafriend {Scenarios.TellLocalBody} (lowercase) -> expect 2c .. 84 00 00 8e delivery and '{Friend} is away.' notice.",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"tell-parity\",\"step\":\"verify-and-reply\"}} -> confirms {Friend} received '{Scenarios.TellLocalBody}', clears AFK, and replies '{Scenarios.TellReplyBody}' to CSR."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveTellRecipientParityAsync(probe, friend, context.OwnedDatabase!);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request, ThrowawayDatabase db)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for tell-parity actions.");
        string step = request.GetProperty("step").GetString() ?? "";
        return Scenarios.RunTellParityStepAsync(actor, "CSR_Tester", step, db);
    }
}
