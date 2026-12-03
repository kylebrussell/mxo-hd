using hds;
using hds.shared;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
namespace hds.Tests;

/// <summary>tempmods.py TauntAggro (1281-1290) on a non-NPC subject: "Redpills are immune to taunt!" / "%2s taunts you."</summary>
[Collection("ConcentrationEnvironment")]
public class TauntRedpillLineTests : IDisposable
{
    readonly Dictionary<string,WorldClient> oldClients=WorldServer.Clients;
    readonly WorldServer oldWorld=Store.world;
    readonly System.Collections.ArrayList oldMobs=WorldServer.mobs;
    public TauntRedpillLineTests()
    {
        WorldServer.Clients=new();WorldServer.mobs=new();Store.world=(WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
    }
    public void Dispose(){WorldServer.Clients=oldClients;WorldServer.mobs=oldMobs;Store.world=oldWorld;}
    static WorldClient Client(uint id,string name,double x,byte org)
    {
        var c=(WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData=new();c.playerData.setCharID(id);c.playerData.setEntityId(id);c.playerData.setDistrictId(1);c.playerData.setOnWorld(true);c.playerData.setUDPSessionEstablished(true);
        c.playerData.pvpFlag=true;
        c.playerInstance=new();c.messageQueue=new();c.viewMan=new();c.Alive=true;
        c.playerInstance.Health.setValue((ushort)1000);c.playerInstance.MaxHealth.setValue((ushort)1000);c.playerInstance.Level.setValue((byte)50);
        c.playerInstance.OrganizationID.setValue(org);
        var n=new byte[32];Encoding.ASCII.GetBytes(name).CopyTo(n,0);c.playerInstance.CharacterName.setValue(n);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x,495,0));
        typeof(WorldClient).GetField("lastUsedTime",BindingFlags.Instance|BindingFlags.NonPublic)!.SetValue(c,TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("lastFlushTick",BindingFlags.Instance|BindingFlags.NonPublic)!.SetValue(c,long.MaxValue);
        WorldServer.Clients[id.ToString()]=c;return c;
    }
    static List<byte[]> Lines(WorldClient c)=>c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>().Select(m=>m.content.Skip(1).ToArray())
        .Where(b=>b.Length>10&&b[0]==0x81&&b[1]==0x67).ToList();

    [Fact]
    public void HostilePlayersInTheFourMetreRadiusGetTheRedpillLines()
    {
        var caster=Client(9501,"Taunter",0,2);
        var near=Client(9502,"Redpill",399,1);
        var far=Client(9503,"Distant",401,1);
        caster.viewMan.addView(9502,1).viewCreated=true;caster.viewMan.addView(9503,1).viewCreated=true;
        Assert.Empty(CombatSpecials.CastTaunt(caster));
        // Caster: ID_ABILITY_CANNOT_TAUNT_HUMANS, target: ID_CLIENT_ABILITY_TAUNT_TARGET; both name TauntAbility 647, [0].
        Assert.Equal(AbilityMessages.AboutAbility(0x600000f5,true,647,"Taunter","Redpill",0),Assert.Single(Lines(caster)));
        Assert.Equal(AbilityMessages.AboutAbility(0xc6001950,false,647,"Taunter","Redpill",0),Assert.Single(Lines(near)));
        Assert.Empty(Lines(far));
    }

    [Fact]
    public void StringIdsAreTheClientTables()
    {
        Assert.Equal(0x600000f5u,unchecked((uint)1610612981));  // ID_ABILITY_CANNOT_TAUNT_HUMANS
        Assert.Equal(0xc6001950u,unchecked((uint)-973072048)); // ID_CLIENT_ABILITY_TAUNT_TARGET
        Assert.Equal(0x600000f5u,CombatSpecials.CannotTauntHumans);
        Assert.Equal(0xc6001950u,CombatSpecials.TauntTarget);
    }
}
