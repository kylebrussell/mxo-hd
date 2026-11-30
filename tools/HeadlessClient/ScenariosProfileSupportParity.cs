using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string ProfileSeedText = "Standing profile";
    public const string ProfileUpdatedText = "Updated standing profile";

    public static async Task ProveProfileSupportParityAsync(HeadlessPlayer player, ThrowawayDatabase? db = null)
    {
        // 1. Stationary /setbackground read (81 94 -> 81 95) flushes immediately without movement.
        player.SkipReceived();
        player.SendRpc("81 94");
        var read1 = await player.WaitForRpcAsync("81 95 05 00 00");
        Check.That(Encoding.Latin1.GetString(read1.Bytes).Contains(ProfileSeedText, StringComparison.Ordinal),
            "Initial /setbackground returns seeded background immediately");

        // 2. Save new background (81 96 -> 81 97 00 00 00 00) and re-read while still stationary.
        player.SkipReceived();
        await SaveBackgroundAsync(player, ProfileUpdatedText, saved: true);
        player.SkipReceived();
        player.SendRpc("81 94");
        var read2 = await player.WaitForRpcAsync("81 95 05 00 00");
        Check.That(Encoding.Latin1.GetString(read2.Bytes).Contains(ProfileUpdatedText, StringComparison.Ordinal),
            "Re-opened /setbackground returns updated background immediately");

        // 3. Features request (81 48 -> 81 49) flushes immediately while stationary.
        player.SkipReceived();
        player.SendRpc("81 48");
        await player.WaitForRpcAsync("81 49");

        // 4. Non-GM snoop (81 57) and empty-slot pill (80 c6) refusals flush immediately while stationary.
        player.SkipReceived();
        player.SendRpc("81 57 02 00 00 00 01 00 00");
        await player.WaitForTextAsync("Snoop requires server-granted GM privileges.");

        player.SkipReceived();
        player.SendRpc("80 c6 14 00");
        await player.WaitForTextAsync("That slot does not contain a usable pill.");

        // 5. Support KB categories (81 b7 -> 81 b8), KB search (81 b9 -> 81 ba),
        //    create petition (81 b0 -> 81 b1), list (81 b2 -> 81 b3), and cancel (81 b0 -> 81 b1).
        player.SkipReceived();
        player.SendRpc("81 b7");
        await player.WaitForRpcAsync("81 b8");

        player.SkipReceived();
        player.SendRpc(ClientActionRequests.String(ClientActionRequests.Packet(0xb9, 4), 2, "reconstruct"));
        var kb = await player.WaitForRpcAsync("81 ba");
        Check.That(Encoding.Latin1.GetString(kb.Bytes).Contains("local-stuck", StringComparison.Ordinal),
            "KB search returns matching local article");

        player.SkipReceived();
        player.SendRpc(ClientActionRequests.String(ClientActionRequests.Packet(0xb0, 10), 6, "Stationary support check"));
        var ack = await player.WaitForRpcAsync("81 b1 00 00 00 00");
        uint ticketId = BitConverter.ToUInt32(ack.Bytes, 6);
        Check.That(ticketId > 0, "Local petition created with positive ticket ID");
        await player.WaitForTextAsync($"Local petition #{ticketId} saved");

        player.SkipReceived();
        player.SendRpc("81 b2");
        await player.WaitForRpcAsync("81 b3");

        player.SkipReceived();
        var cancelReq = ClientActionRequests.Packet(0xb0, 10);
        ClientActionRequests.U32(cancelReq, 2, ticketId);
        cancelReq[9] = 1;
        player.SendRpc(ClientActionRequests.String(cancelReq, 6, ""));
        await player.WaitForRpcAsync("81 b1 00 00 00 00");
        await player.WaitForTextAsync($"Local petition #{ticketId} cancelled.");

        if (db != null)
        {
            Check.Equal(ProfileUpdatedText, await SavedBackgroundAsync(db, player.CharId),
                "Updated background persisted in DB");
            Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM local_support_tickets WHERE id={ticketId} AND charId={player.CharId} AND cancelled=1"),
                "Cancelled petition persisted with cancelled=1");
        }

        Check.Equal(0, player.World.Problems.Count, "Profile & support framing clean");
    }

    private static async Task ProfileSupportParity(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("ProfileUser")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Info = 500
        });
        await context.Database.ExecuteAsync(
            $"UPDATE characters SET background='{ProfileSeedText}' WHERE charId={player.CharId};");
        await player.EnterWorldAsync();
        await ProveProfileSupportParityAsync(player, context.Database);
    }
}
