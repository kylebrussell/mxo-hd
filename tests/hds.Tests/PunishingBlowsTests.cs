using hds;
using hds.shared;
namespace hds.Tests;

[Collection("DelayedActions")]
public class PunishingBlowsTests
{
    private sealed class Target : TimedEffects.Subject
    {
        public bool Living=true;
        public uint Flags;
        internal override WorldClient Context=>null!;
        internal override bool Alive=>Living;
        internal override uint ConditionFlags=>Flags;
        internal override void Applied(TempMods.Effect e,List<TimedEffects.Active> a,TimedEffects.Active i,List<TimedEffects.Active> r){}
        internal override bool Ticked(TimedEffects.Active m,int damage)=>true;
        internal override void Ended(List<TimedEffects.Active> m){}
    }

    [Theory]
    // calcDamageForLoser: +0.15 and +stat212/100 only once a vulnerability is exploited; no base15 otherwise.
    [InlineData(100,15,1,130)] [InlineData(100,0,1,115)] [InlineData(200,30,2,290)]
    [InlineData(100,15,0,100)] [InlineData(65535,15,1,65535)] [InlineData(-1,15,1,0)]
    public void StockMultiplierNeedsAnExploitedVulnerability(int raw,int stat,int exploited,int expected)
        =>Assert.Equal(expected,PunishingBlows.Amount(raw,stat,exploited));

    [Fact]
    public void NoShippedCallerCreatesAnExploitedVulnerability()
    {
        // generateVulnerabilities/generateExploitsForPlayers are defined in interlock/combat_resolution.py, gated by
        // consolevar.CombatTacticVulner, and never called from combat.ResolveCombat or any other shipped script.
        Assert.Equal(0,PunishingBlows.ExploitedVulnerabilities);
        string root=AppContext.BaseDirectory;
        while(!File.Exists(Path.Combine(root,"hds.sln"))) root=Path.GetDirectoryName(root)!;
        var scripts=Directory.GetFiles(Path.Combine(root,"research","client-scripts"),"*.py",SearchOption.AllDirectories);
        foreach(string name in new[]{"generateVulnerabilities","generateExploitsForPlayers","generateExploits"})
            Assert.All(scripts,file=>Assert.DoesNotContain(File.ReadAllLines(file),line=>
                line.Contains(name+"(")&&!line.TrimStart().StartsWith("def ")&&!line.Contains("generateExploits(player")));
    }

    [Fact]
    public void MissingOwnersPassDamageThrough()
    {
        Assert.Equal(100,PunishingBlows.Npc(null!,null!,100));
        Assert.Equal(100,PunishingBlows.Player(null!,null!,100));
    }

    private static WorldClient Client(uint district=1)
    {
        var client=(WorldClient)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData=new ClientData();client.playerInstance=new PlayerCharacter();client.messageQueue=new MessageQueue();
        typeof(WorldClient).GetField("lastUsedTime",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Instance)!.SetValue(client,TimeUtils.getUnixTimeUint32());
        client.Alive=true;client.playerData.setOnWorld(true);client.playerData.setDistrictId(district);
        client.playerInstance.Level.setValue((byte)50);client.playerInstance.Health.setValue((ushort)1000);
        client.playerInstance.MaxHealth.setValue((ushort)1000);client.playerInstance.InnerStrengthAvailable.setValue((ushort)100);
        client.playerInstance.InnerStrengthMax.setValue((ushort)100);
        typeof(WorldClient).GetField("lastFlushTick",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Instance)!.SetValue(client,long.MaxValue);
        return client;
    }

    [Fact]
    public void Real16ToggleDrainsAndPublishes212WithoutChangingDamageAgainstAnyState()
    {
        // Ending the target's state publishes its flags to watchers; keep that broadcast out of shared test state.
        var previousWorld=Store.world;Store.world=null!;
        try
        {
        var source=Client();var target=Client();
        using var owner=new BuffDrainTestOwner(source);
        AbilityPassives.SetLoaded(source,new[]{((ushort)16,(ushort)50)},true);
        Assert.True(AbilityBuffs.Apply(source,16));
        Assert.Equal(15,AbilityStats.Player(source,212));
        var active=source.playerData.activeBuffs[16];Assert.Equal(1,active.Definition.DrainAmount);Assert.Equal(1,active.Definition.DrainSeconds);
        // Daze/Off Balance flags, Stun and Off Balance states: none is an exploited vulnerability.
        foreach(uint flags in new uint[]{0,2,4,6}){target.playerData.conditionStateFlags=flags;Assert.Equal(100,PunishingBlows.Player(source,target,100));}
        TimedEffects.ForPlayer(target).Effects.Apply(999,new[]{new TimedEffects.Active{Target=TempMods.OffBalanceAbility,Proc=TempMods.Proc.State,Seconds=5}},TimeUtils.GetSimTimeSeconds());
        Assert.Equal(100,PunishingBlows.Player(source,target,100));
        source.playerInstance.InnerStrengthAvailable.setValue((ushort)1);
        AbilityBuffs.TickDrain(source,16,active.Generation);AbilityBuffs.TickDrain(source,16,active.Generation);
        Assert.False(source.playerData.activeBuffs.ContainsKey(16));
        Assert.Equal(0,AbilityStats.Player(source,212));
        TimedEffects.Clear(TimedEffects.ForPlayer(source));TimedEffects.Clear(TimedEffects.ForPlayer(target));
        }
        finally{Store.world=previousWorld;}
    }

    [Fact]
    public void DedicatedModeUsesNormal16AndOnlyExistingScopedTargetStatePreparation()
    {
        var mode=NativeQa.NativeQaModes.Find("punishing-blows");Assert.Equal("punishing-blows",mode.Name);
        Assert.Contains((ushort)16,mode.Plan.Abilities);Assert.False(mode.Plan.FixedCallbackRolls);
        Assert.Equal("1",mode.Plan.EnvironmentOverrides["MXO_CONDITIONAL_THROW_QA"]);
        Assert.Contains("stock",mode.Plan.ReadyMessages.Single());
        Assert.DoesNotContain((ushort)885,mode.Plan.Abilities);
    }
}
