using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static IReadOnlyDictionary<string,string> ProgressionFixtureEnvironment =>
        new Dictionary<string,string> { ["MXO_DEV_COMMANDS"]="1", ["MXO_MOBS"]="", ["MXO_AGGRO"]="0" };

    /// <summary>
    /// A fresh level 1 character goes to level 3 through the dev ?progression fixture and then spends what the levels
    /// gave it: Info on Awakened 1 to 2 (80 b7) and both attribute points (80 b5). Every step goes through the ordinary
    /// handlers and is checked on the wire and in the database, then after an ordinary relog.
    /// </summary>
    private static async Task ProgressionFixture(ScenarioContext context)
    {
        Check.That(context.Database.Name.StartsWith("mxotest_",StringComparison.Ordinal),"Owned disposable database only");
        var bases=CharacterAttributes.All.ToDictionary(a=>a,a=>CharacterAttributes.BaseValue(a));
        var p=await context.AddPlayerAsync(new CharacterSeed("ProgressionQa")
        {
            Level=1, Experience=0, Info=0, Health=150, MaxHealth=150, InnerStrength=100, MaxInnerStrength=100,
            OwnedLoadedAbilities=new (ushort,ushort)[]{(2,1)}, AttributeValues=bases
        });
        string where=" WHERE charId="+p.CharId;
        await p.EnterWorldAsync();

        // 1. nearlevel 3 from 0 XP: 4,999 XP in one ordinary gain, which crosses level 2 on the way.
        int view=p.World.ViewSnapshot().Count;
        p.SendChat("?progression nearlevel 3");
        await p.WaitForRpcAsync(r=>OpenWorldFirstLevelFixture.FightingGain(r.Bytes,4999),"nearlevel gain",TimeSpan.FromSeconds(10));
        await p.WaitForTextAsync("XP set one short of level 3: 4999");
        Check.Equal(4999L,await context.Database.LongAsync("SELECT exp FROM characters"+where),"Nearlevel XP saved");
        Check.Equal(2L,await context.Database.LongAsync("SELECT level FROM characters"+where),"Crossing 500 saved level 2, not 3");
        await p.WaitUntilAsync(()=>p.World.ViewSnapshot().Skip(view).Any(v=>v.AsSpan().IndexOf(LevelUpPrefix(2))>=0),"own-view level 2",TimeSpan.FromSeconds(10));

        // 2. Refused: nearlevel cannot lower XP or repeat, and sends no gain.
        int rpc=p.World.RpcSnapshot().Count;
        p.SendChat("?progression nearlevel 2");
        await p.WaitForTextAsync("nearlevel 2 only raises XP");
        Check.That(!p.World.RpcSnapshot().Skip(rpc).Any(r=>r.Bytes.Length>1&&r.Bytes[0]==0x80&&r.Bytes[1]==0xe6),"A refused nearlevel grants nothing");

        // 3. kill: an equal-level weakling at level 2 is 391 XP (retail's captured reward), which crosses level 3.
        view=p.World.ViewSnapshot().Count;rpc=p.World.RpcSnapshot().Count;
        p.SendChat("?progression kill");
        await p.WaitForRpcAsync(r=>OpenWorldFirstLevelFixture.FightingGain(r.Bytes,391),"equal-level kill gain",TimeSpan.FromSeconds(10));
        await p.WaitUntilAsync(()=>context.Database.LongAsync("SELECT level FROM characters"+where).GetAwaiter().GetResult()==3,"level 3 saved",TimeSpan.FromSeconds(10));
        Check.Equal(5390L,await context.Database.LongAsync("SELECT exp FROM characters"+where),"Kill XP saved");
        await p.WaitUntilAsync(()=>p.World.ViewSnapshot().Skip(view).Any(v=>v.AsSpan().IndexOf(LevelUpPrefix(3))>=0),"own-view level 3",TimeSpan.FromSeconds(10));
        Check.That(p.World.RpcSnapshot().Skip(rpc).Any(r=>r.Bytes.Length>10&&r.Bytes[0]==0x81&&r.Bytes[1]==0x8c&&BitConverter.ToUInt32(r.Bytes,6)==0x8000002e),"Level 3 advice window");
        Check.Equal(250L,await context.Database.LongAsync("SELECT healthM FROM characters"+where),"Max health 250 at level 3");
        Check.Equal(106L,await context.Database.LongAsync("SELECT innerStrM FROM characters"+where),"Max inner strength 106 at level 3");

        // 4. Info for training, then Awakened 1 to 2 for retail's captured 800.
        p.SendChat("?progression info 800");
        await p.WaitForTextAsync("Info now 800");
        Check.Equal(800L,await context.Database.LongAsync("SELECT cash FROM characters"+where),"Info saved");
        long slot=await context.Database.LongAsync($"SELECT slot FROM char_abilities WHERE char_id={p.CharId} AND ability_id={0x80000000L|(2L<<10)}");
        p.SendRpc($"80 b7 02 00 {Le((ushort)slot)} 01");
        await p.WaitForRpcAsync("80 b8 02 00 02 00 00 00 00 00");
        Check.Equal(0L,await context.Database.LongAsync("SELECT cash FROM characters"+where),"Training spent 800 Info");
        Check.Equal(2L,await context.Database.LongAsync($"SELECT level FROM char_abilities WHERE char_id={p.CharId} AND slot={slot}"),"Awakened trained to 2");

        // 5. Level 3 gives two attribute points: both commit, a third is refused.
        p.SendRpc($"80 b5 04 00 02 00 00 {CharacterAttributes.Focus:x2} 00 00 00 01 00 {CharacterAttributes.Reason:x2} 00 00 00 01");
        var raised=await p.WaitForRpcAsync(r=>r.Bytes.Length>=8&&r.Bytes[0]==0x80&&r.Bytes[1]==0xb6,"attribute reply",TimeSpan.FromSeconds(10));
        Check.Equal(0u,BitConverter.ToUInt32(raised.Bytes,4),"Two points at level 3 succeed");
        p.SendRpc($"80 b5 04 00 01 00 00 {CharacterAttributes.Vitality:x2} 00 00 00 01");
        var refused=await p.WaitForRpcAsync(r=>r.Bytes.Length>=8&&r.Bytes[0]==0x80&&r.Bytes[1]==0xb6,"third point reply",TimeSpan.FromSeconds(10));
        Check.Equal(0x1800000cu,BitConverter.ToUInt32(refused.Bytes,4),"A third point at level 3 is refused");

        // 6. Status reads back every step.
        p.SendChat("?progression status");
        await p.WaitForTextAsync("Level 3, 5390 XP, next level 4 at 21000 (15610 to go)");

        // 7. Ordinary quit and relog keep it all.
        string username=await context.Database.ScalarAsync("SELECT username FROM users JOIN characters USING(userId)"+where);
        Check.Equal(0,p.World.Problems.Count,"Protocol parser clean");
        p.SkipReceived();p.SendRpc("80 fe 00");await p.WaitForRpcAsync("80 fd");p.Dispose();await Task.Delay(TimeSpan.FromSeconds(33));
        using var restored=await HeadlessPlayer.LoginAsync(context.Server.Address,username,"ProgressionQa");await restored.EnterWorldAsync();
        Check.Equal(3L,await context.Database.LongAsync("SELECT level FROM characters"+where),"Level survives relog");
        Check.Equal(5390L,await context.Database.LongAsync("SELECT exp FROM characters"+where),"XP survives relog");
        Check.Equal((long)bases[CharacterAttributes.Focus]+1,await context.Database.LongAsync(
            $"SELECT level FROM char_abilities WHERE char_id={p.CharId} AND slot={CharacterAttributes.SlotOf(CharacterAttributes.Focus)}"),"Focus point survives relog");
        Check.Equal(0,restored.World.RpcSnapshot().Count(r=>r.Bytes.Length>1&&r.Bytes[0]==0x80&&r.Bytes[1]==0xe6),"Relog replays no gain");
    }

    /// <summary>Own-view level-up attributes: MaxHealth, Level, InnerStrengthMax at the retail steps.</summary>
    private static byte[] LevelUpPrefix(int level)
    {
        ushort hp=PlayerProgression.MaxHealthAtLevel(level),strength=PlayerProgression.MaxInnerStrengthAtLevel(level);
        return Convert.FromHexString($"020002808083{Le(hp).Replace(" ","")}{level:x2}D4{Le(strength).Replace(" ","")}");
    }
}
