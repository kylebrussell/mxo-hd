using System.Runtime.CompilerServices;
using hds;
using hds.world.Structures;

namespace hds.Tests;

/// <summary>Only the mission's holder and the teammates it is shown to may fight its keyed hostiles (client.dll
/// IsOpponent's MissionKey test, retail serverrules.MissionTeamCheck); everyone else's attack and aggro skip them.</summary>
[Collection("WorldState")]
public class MissionOpponentsTests
{
    static WorldClient Client(uint id)
    {
        var client=(WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData=new ClientData();client.playerData.setCharID(id);client.playerData.setDistrictId(1);client.playerData.setOnWorld(true);
        client.LivenessClock=()=>1;client.Alive=true;return client;
    }

    [Fact]
    public void HolderAndTeammateMayFightAKeyedHostileButAPasserByMayNot()
    {
        var prior=WorldServer.Clients;var owner=Client(90101);var helper=Client(90102);var outsider=Client(90103);
        var mission=new Mission{id=399912,district=1};mission.phases.Add(new MissionPhase());
        owner.playerData.activeMission=mission;owner.playerData.missionProgress=new MissionProgress(mission);
        owner.playerData.missionInstanceCounter=47;
        // The passer-by has their own mission whose instance counter happens to be the same number.
        outsider.playerData.missionInstanceCounter=47;
        var hostile=new Mob{missionInstance=47,missionNpcId=1};hostile.setDistrict(1);owner.playerData.missionMobs.Add(hostile);
        var groups=SocialGroups.Instance;var team=groups.CreateTeam(90101,"Holder");groups.AddTeamMember(team.Id,90102,"Helper");
        try
        {
            WorldServer.Clients=new(){{"holder",owner},{"helper",helper},{"outsider",outsider}};
            Assert.True(MissionOpponents.Allows(owner,hostile));
            Assert.True(MissionOpponents.Allows(helper,hostile));
            Assert.False(MissionOpponents.Allows(outsider,hostile));
            groups.RemoveTeamMember(team.Id,90102);
            Assert.False(MissionOpponents.Allows(helper,hostile));
            // A solo holder (no team) still owns its hostiles.
            groups.RemoveTeamMember(team.Id,90101);
            Assert.True(MissionOpponents.Allows(owner,hostile));
        }
        finally
        {
            groups.RemoveTeamMember(team.Id,90101);groups.RemoveTeamMember(team.Id,90102);WorldServer.Clients=prior;
        }
    }

    [Fact]
    public void AmbientFriendlyAndTutorialNpcsAreNotGated()
    {
        var outsider=Client(90104);
        var ambient=new Mob();ambient.setDistrict(1);
        Assert.True(MissionOpponents.Allows(outsider,ambient));
        var friendly=new Mob{missionInstance=47,isFriendly=true};
        Assert.True(MissionOpponents.Allows(outsider,friendly));
        var tutorial=new Mob{missionInstance=47,hostileMissionKey=true};
        Assert.True(MissionOpponents.Allows(outsider,tutorial));
    }

    [Fact]
    public void RefusalIsTheStockNotAnOpponentRecord()
    {
        // 4d <reason 24> <is target reason 0> <force 0> <recast 0> <target handle>: "Target is not an opponent."
        Assert.Equal("4D18000000" + "07000300",
            Convert.ToHexString(PvpCombat.BuildCombatRefused(PvpCombat.RefusedNotOpponent,false,0x00030007)));
    }
}
