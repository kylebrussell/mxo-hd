using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task ProveSubwayLifecycleParityAsync(HeadlessPlayer rider, ThrowawayDatabase db)
    {
        // 1. Malformed short packets (81 40 elevator floor, 81 04 view toggled, 81 8d shortcut, 80 c5 target)
        //    are safely ignored without throwing or disconnecting the session.
        rider.SkipReceived();
        rider.SendRpc("81 40");
        rider.SendRpc("81 40 01");
        rider.SendRpc("81 04 01");
        rider.SendRpc("81 8d 01 00 00 00");
        rider.SendRpc("80 c5 02 00");
        rider.SendRpc("81 54");
        await rider.WaitForRpcAsync("81 54");

        // 2. Locate Tabor Park Yellow Line car (GOID 6568 near 80400, 48500) and open map (80 c7 ... 02 00 -> 81 3a).
        ViewCreation? car = null;
        await rider.WaitUntilAsync(() =>
        {
            var life = rider.World.CurrentOwnViewLife();
            car = life.Events.SelectMany(e => WireFormat.FindCreations(e.Bytes)).LastOrDefault(v =>
                v.Goid == 6568 && v.Attributes.TryGetValue("Position", out var pos) && pos.Length == 24 &&
                Math.Abs(BitConverter.ToDouble(pos, 0) - 80400) <= 800 &&
                Math.Abs(BitConverter.ToDouble(pos, 16) - 48500) <= 800);
            return life.OwnViewReady && car != null;
        }, "Tabor Park Yellow Line subway car view", TimeSpan.FromSeconds(20));

        string useCarRpc = $"80 c7 {Le(car!.ViewId)} {car.SpawnId:x2} 00 02 00";

        // 3. Open map -> start countdown (81 3d -> 81 3e 3c) -> walk 60 m away (> 40 m MaxStationDistance) ->
        //    server sends 81 3e 00 abort automatically and refuses a stale 81 3c pick without reloading the world.
        rider.SkipReceived();
        rider.SendRpc(useCarRpc);
        await rider.WaitForRpcAsync("81 3a");
        rider.SendRpc("81 3d");
        await rider.WaitForRpcAsync("81 3e 3c");

        int reloadsBefore = rider.Received("81 07").Count;
        SendClientPosition(rider, 86400f, -705f, 48500f);
        await rider.WaitForRpcAsync("81 3e 00", TimeSpan.FromSeconds(10));

        // Stale pick for South Vauxton (7 / 2 / 0) from >40 m away is refused with zero 81 07 reload.
        rider.SendRpc($"81 3c {Le((ushort)7)} {Le((ushort)2)} {Le((ushort)0)}");
        rider.SendRpc("81 54");
        await rider.WaitForRpcAsync("81 54");
        Check.Equal(reloadsBefore, rider.Received("81 07").Count, "Out-of-range subway pick must not trigger 81 07 world reload");

        // 4. Return to Tabor Park platform, re-acquire current subway car view, open map, cancel (81 3b),
        //    then reopen and ride to South Vauxton (7 / 2 / 0).
        int creationsBeforeReturn = rider.World.CreationSnapshot().Count;
        SendClientPosition(rider, 80400f, -705f, 48500f);
        ViewCreation? returnedCar = null;
        await rider.WaitUntilAsync(() =>
        {
            returnedCar = rider.World.CreationSnapshot().Skip(creationsBeforeReturn).LastOrDefault(v =>
                v.Goid == 6568 && v.Attributes.TryGetValue("Position", out var pos) && pos.Length == 24 &&
                Math.Abs(BitConverter.ToDouble(pos, 0) - 80400) <= 800 &&
                Math.Abs(BitConverter.ToDouble(pos, 16) - 48500) <= 800);
            return returnedCar != null;
        }, "re-acquired Tabor Park Yellow Line subway car view", TimeSpan.FromSeconds(15));
        string returnedUseCarRpc = $"80 c7 {Le(returnedCar!.ViewId)} {returnedCar.SpawnId:x2} 00 02 00";

        rider.SkipReceived();
        rider.SendRpc(returnedUseCarRpc);
        await rider.WaitForRpcAsync("81 3a");
        rider.SendRpc("81 3b");

        rider.SkipReceived();
        rider.SendRpc(returnedUseCarRpc);
        await rider.WaitForRpcAsync("81 3a");
        rider.SendRpc("81 3d");
        await rider.WaitForRpcAsync("81 3e 3c");

        long oldLife = rider.World.CurrentOwnViewLife().Life;
        rider.SendRpc($"81 3c {Le((ushort)7)} {Le((ushort)2)} {Le((ushort)0)}");
        await rider.WaitForRpcAsync("81 07");
        rider.SendRpc("81 08 00 00 00 00");
        await rider.WaitForRpcAsync($"06 0e 00 {Le(2u)}");
        rider.SendRpc("05");
        await rider.WaitUntilAsync(() =>
        {
            var life = rider.World.CurrentOwnViewLife();
            return life.Life != oldLife && life.OwnViewReady;
        }, "fresh own view after South Vauxton subway arrival", TimeSpan.FromSeconds(20));
        rider.SendRpc("0c 01");

        string savedDistrict = await db.ScalarAsync($"SELECT districtId FROM characters WHERE charId={rider.CharId}");
        Check.Equal("2", savedDistrict, "Subway ride to South Vauxton saved district 2 (Downtown)");
        Check.Equal(0, rider.World.Problems.Count, "Subway lifecycle parity completed without protocol problems");
    }

    private static void SendClientPosition(HeadlessPlayer actor, float x, float y, float z)
    {
        var bytes = new List<byte>(WireFormat.FromHex("02 00 01 08"));
        bytes.AddRange(BitConverter.GetBytes(x));
        bytes.AddRange(BitConverter.GetBytes(y));
        bytes.AddRange(BitConverter.GetBytes(z));
        bytes.AddRange(new byte[] { 0, 0 });
        actor.World.SendViewList(bytes.ToArray());
    }

    private static async Task SubwayLifecycleParity(ScenarioContext context)
    {
        var rider = await context.AddPlayerAsync(new CharacterSeed("SubwayParityRider")
        {
            DistrictId = 1,
            X = 80400,
            Y = -705,
            Z = 48500
        });
        await rider.EnterWorldAsync();
        await ProveSubwayLifecycleParityAsync(rider, context.Database);
    }
}
