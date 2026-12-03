namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>Dev ?npclook (MXO_DEV_COMMANDS=1): a passive hostile wearing exactly the asked look, 2 m north of the
    /// player, for native look comparisons on mission floors. Bad input is refused and spawns nothing.</summary>
    private static async Task DevNpcLookSpawn(ScenarioContext context)
    {
        var p = (await context.AddPlayersInWorldAsync(new CharacterSeed("DevNpcLook") { Level = 50, X = 17000, Y = 495, Z = 2300 }))[0];
        p.SendChat("?npclook 8f0800");
        await p.WaitForTextAsync("Usage: ?npclook");
        p.SendChat("?npclook 8f080058 Robot Look");
        await p.WaitForTextAsync("Spawned 'Robot Look' (8f080058) 2 m north of you.");
        var look = await p.WaitForViewNamedAsync("Robot Look");
        Check.That(look.Attributes.TryGetValue("Description", out var description) && Convert.ToHexString(description) == "8F080058",
            "The NPC wears exactly the asked look");
        Check.That(look.Attributes.TryGetValue("Position", out var at) && at.Length == 24 &&
            Math.Abs(BitConverter.ToDouble(at, 16) - 2500) < 1 && Math.Abs(BitConverter.ToDouble(at) - 17000) < 1,
            "Two metres north of the player");
        Check.That(!look.Attributes.ContainsKey("MissionKey"), "Not a mission actor");
        Check.Equal(1, p.World.CreationSnapshot().Count(v => v.Name == "Robot Look"), "Exactly one look NPC");
        p.SendChat("?npclook 8f080058 weapon=2568 Robot Rifle");
        await p.WaitForTextAsync("Spawned 'Robot Rifle' (8f080058, weapon 2568) 2 m north of you.");
        var armed = await p.WaitForViewNamedAsync("Robot Rifle");
        Check.That(armed.Attributes.TryGetValue("EquippedItemID", out var item) && BitConverter.ToUInt32(item) == 2568,
            "The weapon is carried as EquippedItemID, as a mission NPC's is");
        p.SendChat("?npclook 8f080058 weapon=7 Not A Gun");
        await p.WaitForTextAsync("?npclook refused: weapon=<goid> must be a gun goid");
        Check.Equal(0, p.World.Problems.Count, "Valid creation records");
    }
}
