namespace HeadlessClient;

/// <summary>
/// docs/HOSTING.md "Movement checks": with the checks on (MXO_MOVE_CHECKS=1, the production default) the server keeps
/// the player where it was when the client reports a teleport-sized jump, a sustained speed hack or a position outside
/// the district, and a server-side teleport (?gotopos) still moves the player, who can walk on from there.
/// </summary>
public static partial class Scenarios
{
    // A property, not a field: the scenario list (Scenarios.cs) reads it during static initialisation.
    private static IReadOnlyDictionary<string, string> MovementChecksOn => new Dictionary<string, string>(StillNpcs)
    {
        ["MXO_MOVE_CHECKS"] = "1",
    };

    private static async Task ReportPositionAsync(HeadlessPlayer player, double x, double y, double z)
    {
        player.SkipReceived();
        player.World.SendViewList(WireFormat.FromHex("02 00 01 08").Concat(BitConverter.GetBytes((float)x))
            .Concat(BitConverter.GetBytes((float)y)).Concat(BitConverter.GetBytes((float)z)).Concat(new byte[] { 0, 0 }).ToArray());
        player.SendRpc("81 48");
        await player.WaitForRpcAsync("81 49");
    }

    private static async Task<(float X, float Y, float Z)> ServerPositionAsync(HeadlessPlayer player)
    {
        player.SkipReceived();
        player.SendRpc("81 54");
        RpcRecord reply = await player.WaitForRpcAsync(r => r.Bytes.Length >= 14 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x54, "whereami reply (81 54)");
        return (BitConverter.ToSingle(reply.Bytes, 2), BitConverter.ToSingle(reply.Bytes, 6), BitConverter.ToSingle(reply.Bytes, 10));
    }

    private static async Task MovementSpeedHack(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("MoveChecker") { DistrictId = 1, District = "slums", X = 17000, Y = 495, Z = 2300 });
        await player.EnterWorldAsync();

        // 1. Ordinary running (2000 units/s, 10 updates a second for 3 s) is accepted.
        double x = 17000;
        for (int i = 0; i < 30; i++)
        {
            x += 200;
            await ReportPositionAsync(player, x, 495, 2300);
            await Task.Delay(100);
        }
        var ran = await ServerPositionAsync(player);
        Console.WriteLine($"  after running: server x {ran.X}");
        Check.That(Math.Abs(ran.X - 23000) < 1, $"ordinary running is accepted (server x {ran.X}, sent 23000)");

        // 2. A 500 m jump in one update is a teleport: the server keeps the player where they were.
        await ReportPositionAsync(player, 73000, 495, 2300);
        var jumped = await ServerPositionAsync(player);
        Console.WriteLine($"  after a 500 m jump: server x {jumped.X}");
        Check.That(Math.Abs(jumped.X - 23000) < 1, $"a 500 m jump is put back (server x {jumped.X}, sent 73000)");

        // 3. A speed hack: 20 m per update, 10 updates a second for 5 s (200 m/s, 12x the run). The burst and the
        //    budget allow 12000 + 4000 a second of real time at most (each update here also waits for a barrier).
        double hx = 23000;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        for (int i = 0; i < 50; i++)
        {
            hx += 2000;
            await ReportPositionAsync(player, hx, 495, 2300);
            await Task.Delay(100);
        }
        double seconds = clock.Elapsed.TotalSeconds;
        var hacked = await ServerPositionAsync(player);
        double moved = hacked.X - 23000, sent = hx - 23000;
        Console.WriteLine($"  after the speed hack: server moved {moved} of {sent} in {seconds:0.0} s (allowed {12000 + seconds * 4000:0})");
        Check.That(moved <= 12000 + (seconds + 0.5) * 4000 && moved < sent / 2,
            $"a sustained speed hack is held to the budget (server moved {moved} of {sent} in {seconds:0.0} s)");

        // 4. Outside the district: 5 km under the map (vertical moves are checked only against the district box).
        var before = await ServerPositionAsync(player);
        await Task.Delay(3000); // a full bucket, so only the box can refuse it
        await ReportPositionAsync(player, before.X, -500_000, before.Z);
        var outside = await ServerPositionAsync(player);
        Check.That(Math.Abs(outside.Y - before.Y) < 1, $"a position 5 km under the district is put back (server y {outside.Y})");

        // 5. A server-side teleport (?gotopos, metres) moves the player 1.5 km, and walking on from there is accepted.
        player.SendRpc(BuildChatRpc(0x10, false, "?gotopos 170 5 -1000"));
        await player.WaitForRpcAsync(r => System.Text.Encoding.Latin1.GetString(r.Bytes).Contains("Teleported!", StringComparison.Ordinal), "?gotopos answers Teleported!");
        var teleported = await ServerPositionAsync(player);
        Check.That(Math.Abs(teleported.X - 17000) < 1 && Math.Abs(teleported.Z + 100000) < 1, $"?gotopos moved the player (server {teleported.X}, {teleported.Z})");
        await ReportPositionAsync(player, 17100, 500, -100000);
        var walked = await ServerPositionAsync(player);
        Check.That(Math.Abs(walked.X - 17100) < 1, $"walking on after the teleport is accepted (server x {walked.X})");
    }
}
