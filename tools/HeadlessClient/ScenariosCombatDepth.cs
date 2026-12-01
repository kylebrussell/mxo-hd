namespace HeadlessClient;
public static partial class Scenarios
{
    private static async Task CombatDepthMitigation(ScenarioContext context)
    {
        var caster=await context.AddPlayerAsync(new CharacterSeed("DepthCaster"){Level=50,Experience=(int)hds.PlayerProgression.ExperienceForLevel(50),Organization=1});
        var target=await context.AddPlayerAsync(new CharacterSeed("DepthTarget"){X=17120,Level=50,Organization=2});
        await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id IN ({caster.CharId},{target.CharId})");
        // Since #212 an ordinary load of 315 needs its shipped prerequisites loaded at their required training levels.
        await LoadPrerequisitesAsync(context, caster, 315);
        await caster.EnterWorldAsync(); await target.EnterWorldAsync();
        // Mitigate: seconds * (1 - max(0, determination / 5 - casterLevel) * .066). 315's prerequisites no longer fit a
        // level-10 memory, so a level-50 caster faces Determination 275: the same 5-point margin, 7 s -> 4.69 s.
        target.SendChat("?combatdepth determination 275"); await target.WaitForTextAsync("Determination 275");
        target.SendChat("?pvpflag on"); await target.WaitForViewUpdateAsync(2,OwnPvpFlagOn);
        var view=await caster.WaitForViewNamedAsync(target.Handle);
        await PrepareFreeCastViralFixture(context,caster,315);
        Cast(caster,315,view.ViewId);
        var stun=await target.WaitForRpcAsync(ModPattern(315,102));
        Check.That(Math.Abs(BitConverter.ToSingle(stun.Bytes,18)-4.69f)<.0001,"Target Determination reduces stun fractionally");
        Check.Equal(14f,BitConverter.ToSingle(target.Received(ModPattern(734,681)).Last().Bytes,18),"Immunity stays14 seconds");
        await target.WaitForRpcAsync(ModPattern(315,102,true),TimeSpan.FromSeconds(8));
        Cast(target,967); await target.WaitUntilAsync(()=>context.Server.DebugLog().Contains("Heal 967 -> DepthTarget"),"Act after shortened expiry",TimeSpan.FromSeconds(10));
        target.SendChat("?combatdepth stun");
        await target.WaitForTextAsync("level 5 stun applied");
        Check.Equal(0,caster.World.Problems.Count+target.World.Problems.Count,"Mitigation protocol");
    }
    /// <summary>Owned, loaded rows for every shipped prerequisite of these abilities (not the abilities themselves).</summary>
    private static Task LoadPrerequisitesAsync(ScenarioContext context, HeadlessPlayer player, params ushort[] abilities)
    {
        var rows = abilities.SelectMany(id => hds.AbilityPrerequisites.Current.Closure(id))
            .GroupBy(p => p.Key).Select(g => (Id: g.Key, Level: Math.Max(1, g.Max(p => p.Value))))
            .Where(p => !abilities.Contains(p.Id)).OrderBy(p => p.Id).ToArray();
        if (rows.Length == 0) return Task.CompletedTask;
        return context.Database.ExecuteAsync("INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES " +
            string.Join(",", rows.Select((r, i) => $"({player.CharId},{300 + i},{unchecked((int)(0x80000000u | (uint)r.Id << 10))},{r.Level},1)")));
    }
    private static async Task CombatDepthSneakOpener(ScenarioContext context)
    {
        var spy=await context.AddPlayerAsync(new CharacterSeed("DepthSpy"){Level=50,Organization=1,InnerStrength=500,MaxInnerStrength=500});
        var victim=await context.AddPlayerAsync(new CharacterSeed("DepthVictim"){X=17120,Level=50,Organization=2,Health=5000,MaxHealth=5000});
        await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id IN ({spy.CharId},{victim.CharId})");
        await LoadAbilitiesAsync(context,spy,1112);
        await spy.EnterWorldAsync();await victim.EnterWorldAsync();
        victim.SendChat("?pvpflag on"); await victim.WaitForViewUpdateAsync(2,OwnPvpFlagOn);
        var view=await spy.WaitForViewNamedAsync(victim.Handle);
        // Spy openers require the Spy style to be active (CombatStyles.EnsureStyleFor; refusal 13 otherwise).
        SelectStyle(spy,1112); await spy.WaitForRpcAsync(ModPattern(1112,1032));
        spy.SendChat("?stealth invis"); await spy.WaitForRpcAsync(ModPattern(1116,115));
        Cast(spy,152,view.ViewId);
        await victim.WaitUntilAsync(()=>context.Server.DebugLog().Contains("SneakAttackSpinBackAbility lands on DepthVictim"),"Sneak opener lands",TimeSpan.FromSeconds(12));
        // Spinning Backsweep's stored 28-point base (docs/ABILITY-PARITY-QA.md, Final Spy sweep) plus the sneak 75, with
        // Spy Style's 29% thrown influence: (28 + 75) * 1.29 = 132 (OperativeFinalBatchTests). Without the 75 it would be 36.
        await victim.WaitUntilAsync(()=>OwnHealth(victim)>0 && OwnHealth(victim)<5000-36,"Bonus damage exceeded ordinary base",TimeSpan.FromSeconds(10));
        Check.Equal(5000-132,(int)OwnHealth(victim),"Stealth opener damage 132 includes the sneak bonus and learned Spy Style");
        Check.That(spy.Received(ModPattern(1116,115,true)).Count>0,"Stealth breaks before the delayed hit without losing snapshot");
        Check.Equal(0,spy.World.Problems.Count+victim.World.Problems.Count,"Sneak protocol");
    }
    private static async Task CombatDepthSpecialAndShared(ScenarioContext context)
    {
        var fighter=await context.AddPlayerAsync(NearNpc("DepthFighter") with {Level=50,Health=5000,MaxHealth=5000});
        var second=await context.AddPlayerAsync(NearNpc("DepthSecond",100) with {Health=5000,MaxHealth=5000});
        var observer=await context.AddPlayerAsync(NearNpc("DepthObserver",200));
        await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id IN ({fighter.CharId},{second.CharId},{observer.CharId})");
        foreach(var p in new[]{fighter,second,observer})await p.EnterWorldAsync();
        var a=await fighter.WaitForViewNamedAsync("WinterFrost");var b=await second.WaitForViewNamedAsync("WinterFrost");
        await observer.WaitForViewNamedAsync(fighter.Handle);
        fighter.SendRpc($"40 {HandleOf(a)} 00 6b");
        ushort fv=await WaitForCombatView(fighter),ov=await WaitForCombatView(observer);
        await WaitForEntry(observer,ov);
        second.SendRpc($"40 {HandleOf(b)} 00 6b");
        fighter.SendRpc($"81 51 {Le(a.ViewId)} {a.SpawnId:x2}");
        await EarlySpecialFiresAsync(context,fighter,()=>Cast(fighter,197,a.ViewId),"Own special choreography");
        await WaitForEntry(observer,ov,3); VerifySharedEntry(fighter,fv,observer,ov);
        await Task.Delay(5000);
        string log=context.Server.DebugLog();
        var times=System.Text.RegularExpressions.Regex.Matches(log,@"\[COMBAT-NPC\] action WinterFrost at ([0-9.]+)")
            .Select(m=>double.Parse(m.Groups[1].Value,System.Globalization.CultureInfo.InvariantCulture)).ToArray();
        Check.That(times.Length>=2,"NPC retaliates during shared combat");
        for(int i=1;i<times.Length;i++)Check.That(times[i]-times[i-1]>=4.49,"Two timers cannot multiply the NPC action cadence");
        second.SendRpc("44 00");
        await fighter.WaitUntilAsync(()=>context.Server.DebugLog().Contains("Combat ended: AttackerFled"),"Second fighter leaves",TimeSpan.FromSeconds(5));
        int before=ViewUpdateValues(fighter,a.ViewId,NpcHealthUpdate).Count;
        await fighter.WaitUntilAsync(()=>ViewUpdateValues(fighter,a.ViewId,NpcHealthUpdate).Count>before,"Remaining combat continues",TimeSpan.FromSeconds(10));
        fighter.SendRpc("44 00");
        Check.Equal(0,fighter.World.Problems.Count+second.World.Problems.Count+observer.World.Problems.Count,"Shared special protocol");
    }
    /// <summary>
    /// HeadButt (197) pressed right after entry must become the next move at once and fire. Its shipped CastRequiredStates
    /// (2) needs the opponent Dazed, which a won Speed opening only sometimes inflicts, so the selected NPC is dazed first
    /// (?combatdepth daze); without that the cast is refused (AbilityRefusals.TargetStateRequired, logged "Denied 197").
    /// The first cast must queue; a queued special whose round roll loses is dropped, and only then is it pressed again.
    /// </summary>
    private static async Task EarlySpecialFiresAsync(ScenarioContext context, HeadlessPlayer player, Action cast, string label)
    {
        const string Queued = "HeadButtAbility is the next move", Fired = "animation 284 (HeadButt)", Tick = "[COMBAT] Tick - Round";
        int cursor = context.Server.DebugLog().Length;
        byte[] dazed = System.Text.Encoding.Latin1.GetBytes("Daze fixture applied");
        int Dazes() => player.World.RpcSnapshot().Count(r => BytePattern.IndexOf(r.Bytes, dazed, 0) >= 0);
        int before = Dazes();
        player.SendChat("?combatdepth daze 2");
        await player.WaitUntilAsync(() => Dazes() > before, label + ": daze applied to the selected NPC", TimeSpan.FromSeconds(5));
        cast();
        await player.WaitUntilAsync(() => context.Server.DebugLog()[cursor..].Contains(Queued) || context.Server.DebugLog()[cursor..].Contains("Denied 197") ||
            context.Server.DebugLog()[cursor..].Contains("not queued"), label + ": early special answered", TimeSpan.FromSeconds(5));
        string answer = context.Server.DebugLog()[cursor..];
        Check.That(answer.Contains(Queued), label + ": the special pressed right after entry is the next move (" +
            string.Join(" | ", answer.Split('\n').Where(l => l.Contains("Denied 197") || l.Contains("not queued")).Take(2)) + ")");
        DateTime deadline = DateTime.UtcNow + TimeSpan.FromSeconds(45);
        int presses = 1;
        while (true)
        {
            string since = context.Server.DebugLog()[cursor..];
            if (since.Contains(Fired)) return;
            if (DateTime.UtcNow > deadline) throw new TimeoutException($"{label}: HeadButt queued but did not fire after {presses} presses");
            if (System.Text.RegularExpressions.Regex.Matches(since, System.Text.RegularExpressions.Regex.Escape(Tick)).Count >= 3)
            {
                cursor = context.Server.DebugLog().Length;
                player.SendChat("?combatdepth daze 2");
                cast(); presses++;
            }
            await Task.Delay(100);
        }
    }
    private static async Task CombatDepthFixture(ScenarioContext context)
    {
        var player=await context.AddPlayerAsync(NearNpc("DepthFixture") with {Level=50,Organization=1,Health=5000,MaxHealth=5000});
        await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id={player.CharId}");
        await player.EnterWorldAsync();var mob=await player.WaitForViewNamedAsync("WinterFrost");
        player.SendRpc($"81 51 {Le(mob.ViewId)} {mob.SpawnId:x2}");
        player.SendChat("?combatdepth status");await player.WaitForTextAsync("combatants 0");
        player.SendRpc($"40 {HandleOf(mob)} 00 6b");await WaitForCombatView(player);
        player.SendChat("?combatdepth join");await player.WaitForTextAsync("joins selected NPC");
        await Task.Delay(4000);player.SendChat("?combatdepth status");await player.WaitForTextAsync("combatants 2");
        await EarlySpecialFiresAsync(context,player,()=>player.SendChat("?combatdepth cast 197"),"Fixture uses real ability queue");
        player.SendChat("?combatdepth off");await player.WaitForTextAsync("fixture removed");
        player.SkipReceived();player.SendChat("?combatdepth status");await player.WaitForTextAsync("combatants 1");
        player.SendRpc("44 00");
        player.SendChat("?combatdepth sightgap");await player.WaitForTextAsync("sightgap");
        await player.WaitUntilAsync(()=>context.Server.DebugLog().Contains("floor-mesh sight blocked"),"Fixture gap blocks level0 detection",TimeSpan.FromSeconds(12));
        player.SendChat("?combatdepth sightclear");await player.WaitForTextAsync("sightclear");
        await player.WaitUntilAsync(()=>context.Server.DebugLog().Contains("DuelBot 1111 off (revealed)"),"Fixture clear floor reveals level0 bot",TimeSpan.FromSeconds(12));
        player.SendChat("?combatdepth off");
        Check.Equal(0,player.World.Problems.Count,"Fixture protocol");
    }
    private static async Task CombatDepthStealthSight(ScenarioContext context)
    {
        var watcher=await context.AddPlayerAsync(new CharacterSeed("DepthSightWatcher"){X=23828.3,Y=1295,Z=13984.9,Level=50,Organization=1});
        var spy=await context.AddPlayerAsync(new CharacterSeed("DepthSightSpy"){X=23540.7,Y=1295,Z=15548.3,Level=5,Organization=2});
        await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id IN ({watcher.CharId},{spy.CharId})");
        await watcher.EnterWorldAsync();await spy.EnterWorldAsync();
        var seen=await watcher.WaitForViewNamedAsync(spy.Handle);
        spy.SendChat("?pvpflag on");await spy.WaitForViewUpdateAsync(2,OwnPvpFlagOn);
        // The watcher faces +Z, within the60degree cone and detection radius, on the same floor.
        // The shipped floor mesh has a gap along this straight segment; initial watching must not refuse Sneak.
        Cast(spy,1111);await spy.WaitForRpcAsync(ModPattern(1111,881));
        await watcher.WaitForViewUpdateAsync(1,$"01 01 00 {Le(seen.ViewId)}",TimeSpan.FromSeconds(10));
        await spy.WaitUntilAsync(()=>context.Server.DebugLog().Contains("floor-mesh sight blocked"),"Periodic sight rejects the mapped gap before detection roll",TimeSpan.FromSeconds(12));
        Check.That(spy.Received(ModPattern(1111,881,true)).Count==0,"Blocked watcher does not reveal Sneak");
        Check.Equal(0,spy.World.Problems.Count+watcher.World.Problems.Count,"Sight protocol");
    }
    private static ushort OwnHealth(HeadlessPlayer player) => ViewUpdateValues(player,2,"02 80 80 80 40").LastOrDefault();
}
