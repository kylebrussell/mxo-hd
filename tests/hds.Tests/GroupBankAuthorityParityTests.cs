using hds;
using Xunit;

namespace hds.Tests;

public sealed class GroupBankAuthorityParityTests
{
    [Fact]
    public void CanWithdrawFromCrewBank_AllowsOnlyCaptainOrFirstMate()
    {
        // Stock ViewCrew::UpdateButtons (client.dll 0x6208ea6f..0x6208eaed): Withdraw enabled only for Captain or First Mate.
        Assert.True(FCHandler.CanWithdrawFromCrewBank("Cap", "Cap", isCaptain: true, isFirstMate: false));
        Assert.True(FCHandler.CanWithdrawFromCrewBank("cap", "Cap", isCaptain: false, isFirstMate: false));
        Assert.True(FCHandler.CanWithdrawFromCrewBank("Mate", "Cap", isCaptain: false, isFirstMate: true));
        Assert.True(FCHandler.CanWithdrawFromCrewBank("Member", "Cap", isCaptain: true, isFirstMate: false));

        Assert.False(FCHandler.CanWithdrawFromCrewBank("PlainMember", "Cap", isCaptain: false, isFirstMate: false));
        Assert.False(FCHandler.CanWithdrawFromCrewBank("", "Cap", isCaptain: false, isFirstMate: false));
        Assert.False(FCHandler.CanWithdrawFromCrewBank(null, "Cap", isCaptain: false, isFirstMate: false));
    }

    [Fact]
    public void CanWithdrawFromFactionBank_AllowsOnlyRankOneCrewCaptain()
    {
        // Stock ViewFaction::UpdateButtons (client.dll 0x620b0b30..0x620b0c1e; 0x5a000000/0x5a000006/0x5a000007):
        // Withdraw enabled only for a Rank 1 crew captain.
        Assert.True(FCHandler.CanWithdrawFromFactionBank("LeadCap", "LeadCap", storedRank: 1, factionMasterHandle: "LeadCap"));
        Assert.True(FCHandler.CanWithdrawFromFactionBank("PeerCap", "PeerCap", storedRank: 1, factionMasterHandle: "LeadCap"));
        Assert.True(FCHandler.CanWithdrawFromFactionBank("leadcap", "LeadCap", storedRank: 0, factionMasterHandle: "LeadCap"));

        // Rank 2..5 captains cannot withdraw even though they lead their own crew.
        Assert.False(FCHandler.CanWithdrawFromFactionBank("PeerCap", "PeerCap", storedRank: 2, factionMasterHandle: "LeadCap"));
        Assert.False(FCHandler.CanWithdrawFromFactionBank("PeerCap", "PeerCap", storedRank: 5, factionMasterHandle: "LeadCap"));
        Assert.False(FCHandler.CanWithdrawFromFactionBank("PeerCap", "PeerCap", storedRank: 0, factionMasterHandle: "LeadCap"));

        // Non-captain members (including First Mates of a Rank 1 crew) cannot withdraw from the faction bank.
        Assert.False(FCHandler.CanWithdrawFromFactionBank("FirstMate", "LeadCap", storedRank: 1, factionMasterHandle: "LeadCap"));
        Assert.False(FCHandler.CanWithdrawFromFactionBank("PlainMember", "PeerCap", storedRank: 1, factionMasterHandle: "LeadCap"));
        Assert.False(FCHandler.CanWithdrawFromFactionBank("", "LeadCap", storedRank: 1, factionMasterHandle: "LeadCap"));
    }
}
