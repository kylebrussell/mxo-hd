using hds;

namespace hds.Tests;

/// <summary>CombatHandler.QueueRefusal: when an ability can become the next close-combat move, and why not.</summary>
public class CombatQueueRefusalTests
{
    private const uint Target = (2u << 16) | 5; // spawn 2, view 5

    private static CombatSession Started(Mob? defender = null)
    {
        var session = new CombatSession(null, defender ?? new Mob(), Target, CombatSession.CombatType.Melee);
        session.Start(60_000);
        return session;
    }

    [Fact]
    public void ASpecialPressedRightAfterEntryQueues()
    {
        // StartCombat sets the opening move and resolves it at once, then sets the next move: a special pressed before
        // the first new round therefore has a move to replace, as retail queued one in 53 of 151 captured fights.
        var session = Started();
        try
        {
            session.CurrentMove = new CombatInterlock.Move { Seq = 2 };
            Assert.Null(CombatHandler.QueueRefusal(session, 5, Target));
            Assert.Null(CombatHandler.QueueRefusal(session, 5, null));
        }
        finally { session.Stop(CombatSession.CombatEndReason.AttackerFled); }
    }

    [Fact]
    public void EveryRefusalHasAReason()
    {
        Assert.Equal("no close combat", CombatHandler.QueueRefusal(null, 5, null));
        var idle = new CombatSession(null, new Mob(), Target, CombatSession.CombatType.Melee);
        Assert.Equal("no close combat", CombatHandler.QueueRefusal(idle, 5, null));

        var session = Started();
        var noNpc = new CombatSession(null, null, Target, CombatSession.CombatType.Melee);
        noNpc.Start(60_000);
        try
        {
            Assert.Equal("the fight has no next move yet", CombatHandler.QueueRefusal(session, 5, null));
            session.CurrentMove = new CombatInterlock.Move { Seq = 2 };
            Assert.Equal("view 6 is not the close-combat opponent (view 5)", CombatHandler.QueueRefusal(session, 6, null));
            Assert.Equal("the interlock opponent changed", CombatHandler.QueueRefusal(session, 5, (3u << 16) | 5));
            noNpc.CurrentMove = new CombatInterlock.Move();
            Assert.Equal("not a close-combat fight with an NPC", CombatHandler.QueueRefusal(noNpc, 5, null));
        }
        finally
        {
            session.Stop(CombatSession.CombatEndReason.AttackerFled);
            noNpc.Stop(CombatSession.CombatEndReason.AttackerFled);
        }
    }
}
