using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// Retail's hardline discovery experience: a level 3 character synchronizes Mara Central (1/152) for the first time and
    /// gets 80 fa, then 80 e6 4,358 and 80 e5 with reason 0x1b, exactly luizoe Unknown 17:38:41. A second Synchronize pays
    /// nothing. ?progression unsync forgets it so the native check can repeat.
    /// </summary>
    /// <summary>
    /// HardlineUploadRequired on: the login list (CharacterData 8) then holds the character's own rows, so the stock booth
    /// offers Synchronize for one it lacks. With it off every hardline is listed and the booth never offers it.
    /// </summary>
    private static IReadOnlyDictionary<string,string> HardlineDiscoveryEnvironment =>
        new Dictionary<string,string>(ProgressionFixtureEnvironment) { ["HEADLESS_HARDLINE_UPLOAD_REQUIRED"]="1" };

    /// <summary>Whether a login list (logical construct byte, then u32 hardline, per entry) has this hardline.</summary>
    private static bool ListsHardline(IReadOnlyDictionary<byte, byte[]> characterData, ushort map, ushort hardline)
    {
        if (!characterData.TryGetValue(8, out byte[]? list) || !HardlineRegistration.TryLogical(map, out byte logical)) return false;
        for (int i = 0; i + 5 <= list.Length; i += 5)
            if (list[i] == logical && BitConverter.ToUInt32(list, i + 1) == hardline) return true;
        return false;
    }

    private static async Task HardlineDiscoveryExperience(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("HlDiscovery")
            { Level = 3, Experience = 5000, Health = 250, MaxHealth = 250, InnerStrength = 106, MaxInnerStrength = 106 });
        await context.Database.ExecuteAsync($"DELETE FROM char_hardlines WHERE char_id={p.CharId}");
        Check.That(!ListsHardline(p.CharacterData, 1, 152), "An undiscovered hardline is missing from the login list");
        await p.EnterWorldAsync();
        await p.WaitUntilAsync(() => p.ViewsOfGoid(592).Count > 0, "Mara Central booth", TimeSpan.FromSeconds(15));
        var booth = p.ViewsOfGoid(592).Last();

        p.SendRpc($"80 c7 {MissionNpcId(booth)} 08 00");
        await p.WaitForRpcAsync("80 fa 01 00 00 00 98 00 00 00 01");
        await p.WaitForRpcAsync("80 e6 06 11 00 00 1b 00 00 00");   // 4,358, reason 0x1b
        await p.WaitForRpcAsync($"80 e5 {Le(5000u + 4358u)} 1b 00 00 00");
        Check.Equal(9358L, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + p.CharId), "Discovery XP saved");
        Check.Equal(1L, await context.Database.LongAsync($"SELECT COUNT(*) FROM char_hardlines WHERE char_id={p.CharId} AND district_id=1 AND hl_id=152"), "Discovery saved");

        p.SendRpc($"80 c7 {MissionNpcId(booth)} 08 00");
        await p.WaitForRpcAsync("80 fa 01 00 00 00 98 00 00 00 01");
        p.SendRpc("81 48"); await p.WaitForRpcAsync("81 49");
        Check.Equal(1, p.Received("80 e6").Count, "A known hardline pays nothing");

        p.SendChat("?progression unsync");
        await p.WaitForTextAsync("Hardline 1/152 forgotten; Synchronize there pays 4358 XP at level 3. Relog so the booth offers Synchronize.");
        Check.Equal(0L, await context.Database.LongAsync($"SELECT COUNT(*) FROM char_hardlines WHERE char_id={p.CharId}"), "Unsync removed the row");
        Check.Equal(0, p.World.Problems.Count, "Protocol parser clean");

        // An ordinary relog: the login list no longer has 1/152, which is what makes the stock booth offer Synchronize.
        p.SendRpc("80 fe 00"); await p.WaitForRpcAsync("80 fd"); p.Dispose();
        await Task.Delay(TimeSpan.FromSeconds(33)); // ordinary reservation cleanup, as la-hardline-sync
        using var again = await HeadlessPlayer.LoginAsync(context.Server.Address, "user" + p.CharId, p.Handle);
        Check.That(!ListsHardline(again.CharacterData, 1, 152), "After unsync and relog the login list lacks 1/152");
        await again.EnterWorldAsync();
        await again.WaitUntilAsync(() => again.ViewsOfGoid(592).Count > 0, "Mara Central booth after relog", TimeSpan.FromSeconds(15));
        booth = again.ViewsOfGoid(592).Last();
        again.SendRpc($"80 c7 {MissionNpcId(booth)} 08 00");
        await again.WaitForRpcAsync("80 fa 01 00 00 00 98 00 00 00 01");
        await again.WaitForRpcAsync("80 e6 06 11 00 00 1b 00 00 00");
        Check.Equal(13716L, await context.Database.LongAsync("SELECT exp FROM characters WHERE charId=" + p.CharId), "Rediscovery after unsync pays again");
        Check.Equal(0, again.World.Problems.Count, "Protocol parser clean after relog");
    }
}
