using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task ProveHardlineTeleportParityAsync(HeadlessPlayer player, ThrowawayDatabase database)
    {
        const uint maraHl = 49, southVauxtonHl = 7;

        // 1. Direct hardline teleport (81 8e) from Mara Northwest (49, district 1) -> Downtown South Vauxton (7, district 2).
        //    Send a duplicate 81 8e immediately: worldChangePending must drop the duplicate (single 81 07) and
        //    ZERO debug MODAL popups ("User wants teleport from") may be sent.
        int resetsBefore = player.Received("81 07").Count;
        long oldLife = player.World.CurrentOwnViewLife().Life;
        player.SkipReceived();
        string tpRequest = $"81 8e {Le(maraHl)} {Le(1u)} {Le(southVauxtonHl)} {Le(2u)}";
        player.SendRpc(tpRequest);
        player.SendRpc(tpRequest);
        await player.WaitForRpcAsync("81 07");
        await Task.Delay(250);
        Check.Equal(resetsBefore + 1, player.Received("81 07").Count, "Duplicate 81 8e emits only a single 81 07 reset");

        bool anyDebugModal = player.World.RpcSnapshot().Any(r =>
            r.Bytes.Length > 2 && r.Bytes[0] == 0x2e &&
            Encoding.Latin1.GetString(r.Bytes).Contains("User wants teleport from", StringComparison.OrdinalIgnoreCase));
        Check.That(!anyDebugModal, "No debug MODAL dialog emitted on hardline teleport");

        // Complete Downtown load.
        player.SendRpc("81 08 00 00 00 00");
        await player.WaitForRpcAsync($"06 0e 00 {Le(2u)}");
        player.SendRpc("05");
        await player.WaitUntilAsync(() =>
        {
            var life = player.World.CurrentOwnViewLife();
            return life.Life != oldLife && life.OwnViewReady;
        }, "fresh own view after Downtown hardline teleport", TimeSpan.FromSeconds(20));
        player.SendRpc("0c 01");
        Check.Equal(2L, await database.LongAsync($"SELECT districtId FROM characters WHERE charId={player.CharId}"),
            "Player landed in Downtown (district 2)");

        // 2. Exit to Loading Area, then send duplicate 80 ff (Mara Northwest 49): worldChangePending must emit only one 81 07.
        player.SkipReceived();
        player.SendRpc("80 fc 01");
        await player.WaitForRpcAsync("80 fd 00 00 00 00 01 00");
        player.SendRpc("80 fe 01");
        await player.WaitForRpcAsync("81 07");
        player.SendRpc("81 08 00 00 00 00");
        await player.WaitForLoadingAreaAsync();
        player.World.SendRpcs(WireFormat.FromHex($"6c {Le(1u)} {Le(0u)}"), WireFormat.FromHex("05"));
        await player.WaitForRpcAsync($"6d {Le(1u)}");

        int laResetsBefore = player.Received("81 07").Count;
        long laLife = player.World.CurrentOwnViewLife().Life;
        player.SkipReceived();
        string laPick = $"80 ff {Le(1u)} {Le(maraHl)}";
        player.SendRpc(laPick);
        player.SendRpc(laPick);
        await player.WaitForRpcAsync("81 07");
        await Task.Delay(250);
        Check.Equal(laResetsBefore + 1, player.Received("81 07").Count, "Duplicate 80 ff emits only a single 81 07 reset");

        player.SendRpc("81 08 00 00 00 00");
        await player.WaitForRpcAsync($"06 0e 00 {Le(1u)}");
        player.SendRpc("05");
        await player.WaitUntilAsync(() =>
        {
            var life = player.World.CurrentOwnViewLife();
            return life.Life != laLife && life.OwnViewReady;
        }, "fresh own view after LA return to Mara Northwest", TimeSpan.FromSeconds(20));
        player.SendRpc("0c 01");
        Check.Equal(1L, await database.LongAsync($"SELECT districtId FROM characters WHERE charId={player.CharId}"),
            "Player returned to Mara (district 1)");
        Check.Equal(0, player.World.Problems.Count, "Hardline teleport round-trip framing clean");
    }

    private static async Task HardlineTeleportParity(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("HardlineTraveler")
        {
            X = 7800,
            Y = 95,
            Z = 13795,
            Rotation = 192
        });
        await player.EnterWorldAsync();
        await ProveHardlineTeleportParityAsync(player, context.Database);
    }
}
