using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    public static byte[] FindObservedMoodUpdates(HeadlessPlayer watcher, ushort subjectViewId)
    {
        byte lo = (byte)(subjectViewId & 0xff);
        byte hi = (byte)(subjectViewId >> 8);
        var moods = new List<byte>();
        foreach (byte[] section in watcher.World.ViewSnapshot())
        {
            for (int i = 0; i + 5 < section.Length; i++)
            {
                if (section[i] == lo && section[i + 1] == hi &&
                    section[i + 2] == 0x01 && section[i + 3] == 0x01 && section[i + 4] == 0x00)
                {
                    moods.Add(section[i + 5]);
                }
            }
        }
        return moods.ToArray();
    }

    public static async Task ProvePlayerMoodAsync(HeadlessPlayer actor, HeadlessPlayer watcher)
    {
        var actorViewOnWatcher = await watcher.WaitForViewNamedAsync(actor.Handle);
        var watcherViewOnActor = await actor.WaitForViewNamedAsync(watcher.Handle);

        // 1) Actor sets mood 0x0d -> own view gets exact 02 00 01 01 00 0d (never the old broken 02 00 02 02 ...),
        //    and watcher receives <view> 01 01 00 0d.
        actor.SendRpc("35 0d");
        await actor.WaitForViewUpdateAsync(2, "01 01 00 0d");
        await watcher.WaitForViewUpdateAsync(actorViewOnWatcher.ViewId, "01 01 00 0d");

        // Ensure the old corrupted double-wrapped mood payload is never emitted.
        var badPattern = BytePattern.Parse("02 00 02 02 00 01 01 00");
        Check.That(!actor.World.ViewSnapshot().Any(badPattern.Occurs), "No double-wrapped 02 00 02 02 mood update");

        // 2) Watcher sets mood 0x13 -> watcher gets own update and actor sees watcher's update.
        watcher.SendRpc("35 13");
        await watcher.WaitForViewUpdateAsync(2, "01 01 00 13");
        await actor.WaitForViewUpdateAsync(watcherViewOnActor.ViewId, "01 01 00 13");

        // 3) Reset both back to neutral 0x00.
        actor.SendRpc("35 00");
        await actor.WaitForViewUpdateAsync(2, "01 01 00 00");
        await watcher.WaitForViewUpdateAsync(actorViewOnWatcher.ViewId, "01 01 00 00");

        watcher.SendRpc("35 00");
        await watcher.WaitForViewUpdateAsync(2, "01 01 00 00");
        await actor.WaitForViewUpdateAsync(watcherViewOnActor.ViewId, "01 01 00 00");
    }

    private static async Task PlayerMood(ScenarioContext context)
    {
        var pair = await context.AddPlayersInWorldAsync(
            new CharacterSeed("MoodActor") { X = 17000, Y = 495, Z = 2300 },
            new CharacterSeed("MoodWatcher") { X = 17120, Y = 495, Z = 2300 });
        var actor = pair[0];
        var watcher = pair[1];

        await ProvePlayerMoodAsync(actor, watcher);

        // Set actor mood to 0x0d, then log in a late observer to prove Object12 Demeanor creation persistence.
        var actorViewOnWatcher = await watcher.WaitForViewNamedAsync(actor.Handle);
        actor.SendRpc("35 0d");
        await actor.WaitForViewUpdateAsync(2, "01 01 00 0d");
        await watcher.WaitForViewUpdateAsync(actorViewOnWatcher.ViewId, "01 01 00 0d");

        var late1 = (await context.AddPlayersInWorldAsync(
            new CharacterSeed("MoodLateOne") { X = 17180, Y = 495, Z = 2300 }))[0];
        var actorOnLate1 = await late1.WaitForViewNamedAsync(actor.Handle);
        Check.That(actorOnLate1.Attributes.TryGetValue("Demeanor", out byte[]? demeanor) &&
            demeanor.Length == 1 && demeanor[0] == 0x0d,
            "Late observer creation record carries Demeanor 0x0d");

        // Reset to neutral 0x00 -> present late1 receives live clear, and a second late observer sees no non-zero Demeanor.
        actor.SendRpc("35 00");
        await actor.WaitForViewUpdateAsync(2, "01 01 00 00");
        await late1.WaitForViewUpdateAsync(actorOnLate1.ViewId, "01 01 00 00");

        var late2 = (await context.AddPlayersInWorldAsync(
            new CharacterSeed("MoodLateTwo") { X = 17220, Y = 495, Z = 2300 }))[0];
        var actorOnLate2 = await late2.WaitForViewNamedAsync(actor.Handle);
        Check.That(!actorOnLate2.Attributes.TryGetValue("Demeanor", out byte[]? cleared) ||
            (cleared.Length == 1 && cleared[0] == 0),
            "Neutral mood omits non-zero Demeanor on later creation records");

        // Malformed 35 packets are safely ignored and leave the session healthy.
        actor.SendRpc("35");
        actor.SendRpc("35 0d 00");
        actor.SendRpc("35 13");
        await actor.WaitForViewUpdateAsync(2, "01 01 00 13");
        await late1.WaitForViewUpdateAsync(actorOnLate1.ViewId, "01 01 00 13");

        Check.Equal(0, actor.World.Problems.Count, "No protocol problems on actor");
        Check.Equal(0, watcher.World.Problems.Count, "No protocol problems on watcher");
        Check.Equal(0, late1.World.Problems.Count, "No protocol problems on late1");
        Check.Equal(0, late2.World.Problems.Count, "No protocol problems on late2");
    }
}
