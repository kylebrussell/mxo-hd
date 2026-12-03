using System.Text.RegularExpressions;
namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>A neighbourhood contact's own story mission end to end, as the native mode plays it: use The Newsie
    /// (80 c7 .. 02 00), list (80 95/96/97, preview 1, org 0, story mission first), info (title and description), accept with the
    /// briefing (player's name filled) (80 9c org 0, 80 9e waypoint), ride up, defeat Avarice, completion 80 a2 00 and one receipt.</summary>
    private static async Task NeighbourhoodStoryNewsie(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("NewsieRunner")
        {
            X = NeighbourhoodStoryFixture.X, Y = NeighbourhoodStoryFixture.Y, Z = NeighbourhoodStoryFixture.Z,
            DistrictId = NeighbourhoodStoryFixture.DistrictId, District = NeighbourhoodStoryFixture.District,
            Level = 50, Experience = (int)hds.PlayerProgression.ExperienceForLevel(50), Health = 5000, MaxHealth = 5000
        });
        await context.Database.ExecuteAsync("CREATE TABLE IF NOT EXISTS char_missions (charId INT UNSIGNED NOT NULL,missionId INT NOT NULL,completions INT NOT NULL DEFAULT 1,PRIMARY KEY(charId,missionId))");
        await player.EnterWorldAsync();

        ViewCreation newsie = null!;
        await player.WaitUntilAsync(() =>
        {
            newsie = player.ViewsOfGoid(6520).FirstOrDefault(v => v.Attributes.TryGetValue("ContactName", out byte[]? name) &&
                                                                   WireFormat.ZeroTerminated(name) == NeighbourhoodStoryFixture.Contact)!;
            return newsie != null;
        }, "The Newsie's view", TimeSpan.FromSeconds(15));
        Check.Equal(WireFormat.ToHex(BitConverter.GetBytes(NeighbourhoodStoryFixture.ContactId)), WireFormat.ToHex(newsie.Attributes["ContactID"]),
            "Contact id 47 on the view");

        player.SendRpc($"80 c7 {Le(newsie.ViewId)} {newsie.SpawnId:x2} 00 02 00");
        RpcRecord header = await player.WaitForRpcAsync("80 95");
        // Retail introduced a neighbourhood contact (80 a9 <ContactID u16>) just before their first list; client.dll's 80 95
        // handler resolves a preview-1 header's contact only from contacts introduced that way ("Contact: Error" otherwise).
        var beforeHeader = player.World.RpcSnapshot().TakeWhile(r => !ReferenceEquals(r, header)).ToList();
        Check.That(beforeHeader.Count > 0 && WireFormat.ToHex(beforeHeader[^1].Bytes) == "80a92f00",
            "The Newsie introduced (80 a9 2f 00) right before her list header; before it: " +
            string.Join(" | ", beforeHeader.TakeLast(3).Select(r => WireFormat.ToHex(r.Bytes).Substring(0, Math.Min(16, r.Bytes.Length * 2)))));
        Check.Equal("8095" + "00000000" + "0000", WireFormat.ToHex(header.Bytes).Substring(0, 16), "List answer to the contact's use: status 0, request 0");
        Check.Equal("01" + "00" + "2f000000", WireFormat.ToHex(header.Bytes).Substring(20, 12), "Preview 1, org 0, The Newsie");
        await player.WaitForRpcAsync("80 97 00 00");
        var entries = player.Received("80 96");
        Check.That(entries.Count >= 1 && System.Text.Encoding.ASCII.GetString(entries[0].Bytes).Contains(NeighbourhoodStoryFixture.Title),
            "The contact's own story mission is offered first");

        player.SendRpc("80 98 06 00 00 00 01 02 00");
        RpcRecord info = await player.WaitForRpcAsync("80 99");
        string infoText = System.Text.Encoding.ASCII.GetString(info.Bytes);
        Check.That(infoText.Contains(NeighbourhoodStoryFixture.Title) && infoText.Contains(NeighbourhoodStoryFixture.Description),
            "Retail's title and description in the info");

        int acceptAt = player.World.RpcSnapshot().Count;
        player.SendRpc("80 9b 07 00 01");
        RpcRecord accepted = await player.WaitForRpcAsync("80 9c");
        Check.Equal("0000", WireFormat.ToHex(accepted.Bytes).Substring(20, 4), "Org 0 on the accept");
        string Since() => string.Concat(player.World.RpcSnapshot().Skip(acceptAt).Select(r => System.Text.Encoding.ASCII.GetString(r.Bytes)));
        // The briefing (with {player} filled), the waypoint and the goal arrive together; their order is not the point.
        await player.WaitUntilAsync(() => Since().Contains("I'm glad to see you're back, NewsieRunner.") &&
            Since().Contains(NeighbourhoodStoryFixture.BriefingTail) && Since().Contains(NeighbourhoodStoryFixture.Goal) &&
            player.World.RpcSnapshot().Skip(acceptAt).Any(r => r.Bytes.Length > 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x9e),
            "briefing with the player's name, waypoint and goal", TimeSpan.FromSeconds(15));

        await EnterMissionArea(context, player);
        ViewCreation avarice = await VisitMissionNpc(context, player, NeighbourhoodStoryFixture.Target);
        Check.That(avarice.Attributes.TryGetValue("IsEnemy", out var enemy) && enemy[0] == 1 &&
            avarice.Attributes.TryGetValue("MissionKey", out var key) && key.Length == 4 && key[3] == 2, "Avarice is a keyed hostile");
        await DefeatMissionNpc(player, avarice);
        // The goal can land before the corpse window the defeat helper waits for; then the Operator asks the player to
        // leave (80 a1 ... 0x2600000c), and the ride back down completes the mission.
        await player.WaitUntilAsync(() => player.Received("80 a0 01 06 00 01").Count > 0, "Kill Avarice done", TimeSpan.FromSeconds(15));
        await player.WaitUntilAsync(() => context.Server.DebugLog().Contains("goals done; waiting for the player to leave"),
            "the phase waits for the player to leave", TimeSpan.FromSeconds(15));
        Check.Equal(0, player.Received("80 a2 00").Count, "No completion before leaving the area");
        player.SendChat("?missionfloor");
        await player.WaitUntilAsync(() => player.Received("80 a2 00").Count > 0, "mission completed after the ride down", TimeSpan.FromSeconds(20));
        await player.WaitUntilAsync(() => context.Database.LongAsync(
                $"SELECT COUNT(*) FROM char_missions WHERE charId={player.CharId} AND missionId={NeighbourhoodStoryFixture.Mission}").GetAwaiter().GetResult() == 1,
            "one completion receipt", TimeSpan.FromSeconds(10));

        // Back at The Newsie: she still answers with a list (DataLoader.ContactOffer re-offers a finished story chain).
        int creationsAt = player.World.CreationSnapshot().Count;
        await MoveForMissionTest(player, NeighbourhoodStoryFixture.X, NeighbourhoodStoryFixture.Y, NeighbourhoodStoryFixture.Z);
        int listAt = player.World.RpcSnapshot().Count;
        ViewCreation again = null!;
        await player.WaitUntilAsync(() =>
        {
            // Her view was deleted while the player was away; use the one created on the way back.
            again = player.World.CreationSnapshot().Skip(creationsAt).LastOrDefault(v => v.Goid == 6520 &&
                v.Attributes.TryGetValue("ContactName", out byte[]? name) && WireFormat.ZeroTerminated(name) == NeighbourhoodStoryFixture.Contact)!;
            return again != null;
        }, "The Newsie's view again", TimeSpan.FromSeconds(15));
        player.SendRpc($"80 c7 {Le(again.ViewId)} {again.SpawnId:x2} 00 02 00");
        await player.WaitUntilAsync(() => player.World.RpcSnapshot().Skip(listAt).Any(r => r.Bytes.Length > 1 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x97),
            "the second list", TimeSpan.FromSeconds(15));
        Check.That(player.World.RpcSnapshot().Skip(listAt).Count(r => r.Bytes.Length > 1 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0x96) >= 3,
            "The contact's list still answers after the completion");
        Check.Equal(1, player.World.RpcSnapshot().Count(r => WireFormat.ToHex(r.Bytes) == "80a92f00"),
            "The Newsie is introduced once per login");
        Check.Equal(0, player.World.Problems.Count, "Valid records throughout");
    }
}
