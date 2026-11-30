using hds;
namespace hds.Tests;

// A finished area whose next area can't be admitted used to wait without a log line or a word to the player
// whenever no site qualified at all (NoCertifiedNpcSite, NoCertifiedOrdinaryStreetSite). The runtime now notes
// each new refusal once; the headless scenarios mission-next-area-no-npc-site/-no-street-site cover the wire.
public class MissionNextAreaRefusalTests
{
    private static MissionProgress Progress() => new(new Mission { id = 399911, title = "Fixture" });

    [Fact]
    public void ANewRefusalIsReportedOnceAndTold()
    {
        var progress = Progress();
        Assert.True(MissionRuntime.NoteNextAreaRefusal(progress, "NoCertifiedNpcSite", out bool tell));
        Assert.True(tell);
        for (int tick = 0; tick < 5; tick++)
            Assert.False(MissionRuntime.NoteNextAreaRefusal(progress, "NoCertifiedNpcSite", out _));
    }

    [Fact]
    public void AChangedRefusalIsReportedAgain()
    {
        var progress = Progress();
        Assert.True(MissionRuntime.NoteNextAreaRefusal(progress, "NoCertifiedNpcSite", out _));
        Assert.True(MissionRuntime.NoteNextAreaRefusal(progress, "NoCertifiedOrdinaryStreetSite", out bool tell));
        Assert.True(tell);
        Assert.True(MissionRuntime.NoteNextAreaRefusal(progress, "NoCertifiedNpcSite", out _));
    }

    [Fact]
    public void AStaleOwnerIsLoggedButNotTold()
    {
        var progress = Progress();
        Assert.True(MissionRuntime.NoteNextAreaRefusal(progress, "StaleNpcBeforeState", out bool tell));
        Assert.False(tell);
        Assert.True(MissionRuntime.NoteNextAreaRefusal(progress, null, out tell));
        Assert.True(tell);
        Assert.Equal("unknown", progress.nextAreaRefusal);
    }
}
