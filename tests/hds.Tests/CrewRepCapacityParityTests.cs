using System;
using System.Runtime.CompilerServices;
using hds;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

public class CrewRepCapacityParityTests
{
    private static WorldClient MakePlayer(uint charId, string handle, int zionRep = 0, int machineRep = 0, int meroRep = 0)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterID.setValue(charId);
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.ReputationZionMilitary.setValue(unchecked((ushort)zionRep));
        client.playerInstance.ReputationMachines.setValue(unchecked((ushort)machineRep));
        client.playerInstance.ReputationMerovingian.setValue(unchecked((ushort)meroRep));
        client.Alive = true;
        return client;
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(2, true)]
    [InlineData(3, true)]
    [InlineData(7, true)]
    [InlineData(8, false)]
    [InlineData(255, false)]
    public void ValidCrewOrganizationsMatchViewCrewCreationRange(byte org, bool expected)
    {
        Assert.Equal(expected, SocialGroups.IsValidCrewOrg(org));
    }

    [Theory]
    [InlineData(-50, false)]
    [InlineData(0, false)]
    [InlineData(15, false)]
    [InlineData(16, true)]
    [InlineData(100, true)]
    public void CrewOrgReputationRequiresAtLeastSixteen(int rep, bool expected)
    {
        var player = MakePlayer(1001, "RepTest", zionRep: rep);
        Assert.Equal(expected, SocialHandler.HasCrewOrgReputation(player, (byte)MissionContacts.Zion));
    }

    [Fact]
    public void CrewCreateValidationMatchesClientDllErrorCodes()
    {
        var founder = MakePlayer(1001, "Founder", zionRep: 100, machineRep: 15);
        var lowTarget = MakePlayer(1002, "LowTarget", zionRep: 15, machineRep: 100);
        var okTarget = MakePlayer(1003, "OkTarget", zionRep: 16, machineRep: 16);

        // Invalid org -> 0x0d000046 (2e000077)
        Assert.Equal(SocialPackets.CrewCreateInvalidOrg,
            SocialHandler.ValidateCrewCreateOrgAndReputation(0, founder, okTarget));
        Assert.Equal(SocialPackets.CrewCreateInvalidOrg,
            SocialHandler.ValidateCrewCreateOrgAndReputation(8, founder, okTarget));

        // Founder below 16 rep in Machines -> 0x1800000b (2e000072)
        Assert.Equal(SocialPackets.CrewCreateInsufficientReputation,
            SocialHandler.ValidateCrewCreateOrgAndReputation(2, founder, lowTarget));

        // Target below 16 rep in Zion -> 0x0d000028 (c60027a5)
        Assert.Equal(SocialPackets.CrewTargetInsufficientReputation,
            SocialHandler.ValidateCrewCreateOrgAndReputation(1, founder, lowTarget));

        // Both >= 16 rep in Zion -> ResultOk
        Assert.Equal(SocialPackets.ResultOk,
            SocialHandler.ValidateCrewCreateOrgAndReputation(1, founder, okTarget));
    }

    [Fact]
    public void CrewCapacityAndReputationConstantsMatchClientDll()
    {
        // client.dll ViewCrew 0x6208ea3d & world context menu 0x62633be3: cmp eax, 0Ch
        Assert.Equal(12, SocialGroups.MaxCrewMembers);
        // client.dll ViewCrewCreation 0x62090204 & 0x62090535: cmp word ptr [rep], 10h
        Assert.Equal(16, SocialGroups.MinCrewOrgReputation);
        // Wire codes checked by CrewManager 0x621a3ad0 & 0x621a96e8
        Assert.Equal(0x0d00001du, SocialPackets.CrewFull);
        Assert.Equal(0x0d000028u, SocialPackets.CrewTargetInsufficientReputation);
        Assert.Equal(0x0d000046u, SocialPackets.CrewCreateInvalidOrg);
        Assert.Equal(0x1800000bu, SocialPackets.CrewCreateInsufficientReputation);
    }

    [Fact]
    public void CrewCreateAndInviteRefusalPacketsCarryExactStatusCodes()
    {
        byte[] createdFail = SocialPackets.CrewCreated(0, "QARepCrew", 1, SocialPackets.CrewTargetInsufficientReputation);
        Assert.Equal(0x80, createdFail[0]);
        Assert.Equal(0x85, createdFail[1]);
        Assert.Equal(0x0d000028u, BitConverter.ToUInt32(createdFail, 9));

        byte[] inviteFail = SocialPackets.InviteAnswer(SocialPackets.GroupCrew, SocialPackets.CrewTargetInsufficientReputation, "QAFriend");
        Assert.Equal(0x6f, inviteFail[0]);
        Assert.Equal(SocialPackets.GroupCrew, inviteFail[1]);
        Assert.Equal(0x0d000028u, BitConverter.ToUInt32(inviteFail, 4));
    }
}
