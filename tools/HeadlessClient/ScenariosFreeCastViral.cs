using System.Security.Cryptography;
using System.Text.Json;
namespace HeadlessClient;
public static partial class Scenarios
{
    // Only explicitly listed legacy scenarios opt in. Preserve their other outcome controls verbatim.
    private static IReadOnlyDictionary<string,string> FreeCastViralLandingEnvironment(IReadOnlyDictionary<string,string> original)=>new Dictionary<string,string>(original)
    {
        ["MXO_DEV_COMMANDS"]="1",["MXO_FREECAST_VIRAL_QA"]="1",
        ["MXO_FREECAST_VIRAL_QA_ATTACK15"]="32766",["MXO_FREECAST_VIRAL_QA_DEFENSE15"]="15636"
    };
    private static async Task PrepareFreeCastViralFixture(ScenarioContext context,HeadlessPlayer caster,params ushort[] abilities)
    {
        // Test-only SQL establishes ownership; the existing strict QA bridge runs the normal80ae load handler.
        foreach(ushort id in abilities)
        {
            int code=unchecked((int)(0x80000000u | (uint)id<<10));
            await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id={caster.CharId} AND ability_id={code}");
            int slot=500;while(await context.Database.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={caster.CharId} AND slot={slot}")>0)slot++;
            Check.That(slot<0x208,"Owned active fixture ability fits an ordinary archive slot");
            await context.Database.ExecuteAsync($"INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES({caster.CharId},{slot},{code},50,0)");
            string refusal=await QaLoadAsync(caster,id);
            if(refusal==null)continue;
            // The 80ae rules (#206 memory from exp, #212 prerequisites) judge the archive as stored. A seed's exp of 0 gives
            // a level-1 memory budget, and a bare fixture row has no loaded parents. Only when the plain load is refused for
            // that reason: give the stored exp a full budget, load the owned parents at their required levels as the native
            // client's batch would, and archive unrelated template rows (largest first) while the loadout would not fit.
            Check.That(refusal.Contains("prerequisite")||refusal.Contains("memory capacity")||refusal.Contains("level is too low"),
                "Fixture load of "+id+" refused for a reason other than the archive rules; server said: "+refusal);
            await QualifyFixtureArchiveAsync(context,caster,abilities);
            refusal=await QaLoadAsync(caster,id);
            if(refusal!=null)throw new ScenarioFailure("Fixture load of "+id+" refused after qualifying its archive; server said: "+refusal);
        }
    }
    /// <summary>Sends ?qaload and waits for 80 b2; null when loaded, else the text the server sent instead.</summary>
    private static async Task<string?> QaLoadAsync(HeadlessPlayer caster,ushort id)
    {
        int before=caster.Received($"80 b2 {Le(id)}").Count;
        int cursor=caster.World.RpcSnapshot().Count;
        caster.SendChat("?qaload "+id);
        try{await caster.WaitUntilAsync(()=>caster.Received($"80 b2 {Le(id)}").Count>before,"Owned fixture ability loaded through ordinary80ae: "+id,TimeSpan.FromSeconds(5));return null;}
        catch(TimeoutException)
        {
            var said=caster.World.RpcSnapshot().Skip(cursor).Select(r=>System.Text.RegularExpressions.Regex.Matches(System.Text.Encoding.Latin1.GetString(r.Bytes),@"[ -~]{16,}"))
                .SelectMany(m=>m).Select(m=>m.Value).Distinct();
            return string.Join(" | ",said);
        }
    }
    private static async Task QualifyFixtureArchiveAsync(ScenarioContext context,HeadlessPlayer caster,ushort[] abilities)
    {
        await context.Database.ExecuteAsync($"UPDATE characters SET exp=GREATEST(exp,{hds.PlayerProgression.ExperienceForLevel(50)}) WHERE charId={caster.CharId}");
        var parents=abilities.SelectMany(id=>hds.AbilityPrerequisites.Current.Closure(id)).Where(p=>!abilities.Contains(p.Key))
            .GroupBy(p=>p.Key).Select(g=>(Id:g.Key,Level:Math.Max(1,g.Max(p=>p.Value)))).ToArray();
        var needed=abilities.Select(hds.AbilityCatalog.Canonical).Concat(parents.Select(p=>p.Id)).ToHashSet();
        string raw=await context.Database.ScalarAsync($"SELECT IFNULL(GROUP_CONCAT(ability_id),'') FROM char_abilities WHERE char_id={caster.CharId} AND is_loaded=1 AND slot<520");
        var loaded=raw.Split(',',StringSplitOptions.RemoveEmptyEntries).Select(v=>unchecked((uint)int.Parse(v)))
            .Where(hds.AbilityMemory.IsAbility).Select(d=>hds.AbilityCatalog.Canonical(hds.AbilityCatalog.IdOf(d)))
            .Where(id=>hds.AbilityCatalog.Find(id)!=null).ToHashSet();
        int used=loaded.Union(needed).Sum(hds.AbilityMemory.Cost);
        foreach(ushort spare in loaded.Where(id=>!needed.Contains(id)).OrderByDescending(hds.AbilityMemory.Cost).ToArray())
        {
            if(used<=hds.AbilityMemory.ForLevel(50))break;
            await context.Database.ExecuteAsync($"UPDATE char_abilities SET is_loaded=0 WHERE char_id={caster.CharId} AND ability_id={AbilityGoid(spare)}");
            used-=hds.AbilityMemory.Cost(spare);
        }
        foreach(var parent in parents)
        {
            if(await context.Database.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={caster.CharId} AND ability_id={AbilityGoid(parent.Id)} AND slot<520")>0)
            {
                await context.Database.ExecuteAsync($"UPDATE char_abilities SET is_loaded=1,level=GREATEST(level,{parent.Level}) WHERE char_id={caster.CharId} AND ability_id={AbilityGoid(parent.Id)} AND slot<520");
                continue;
            }
            int free=200;while(await context.Database.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={caster.CharId} AND slot={free}")>0)free++;
            Check.That(free<0x208,"Owned fixture parent fits an ordinary archive slot");
            await context.Database.ExecuteAsync($"INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES({caster.CharId},{free},{AbilityGoid(parent.Id)},{parent.Level},1)");
        }
    }
    private static IReadOnlyDictionary<string,string> FreeCastViralEnvironment(bool hit)=>new Dictionary<string,string>(StillNpcs)
    {
        ["MXO_DEV_COMMANDS"]="1",["MXO_FREECAST_VIRAL_QA"]="1",["MXO_FREECAST_VIRAL_QA_ATTACK15"]=hit?"32766":"0",
        ["MXO_FREECAST_VIRAL_QA_DEFENSE15"]=hit?"0":"32766",["MXO_PVP_SERVER"]="1",
        ["MXO_CALLBACK_QA_ROLL15"]="",["MXO_CALLBACK_QA_ROLL100"]=""
    };
    private static async Task FreeCastViralWire(ScenarioContext context,bool hit)
    {
        var caster=await context.AddPlayerAsync(NearNpc("ViralCaster") with{Organization=1,Health=5000,MaxHealth=5000,InnerStrength=2000,MaxInnerStrength=2000});
        var victim=await context.AddPlayerAsync(NearNpc("ViralVictim",100) with{Organization=2,Health=5000,MaxHealth=5000,InnerStrength=2000,MaxInnerStrength=2000});
        var observer=await context.AddPlayerAsync(NearNpc("ViralObserver",200) with{Organization=1,Health=5000,MaxHealth=5000});
        int CurrentHealth()
        {
            var updates=ViewUpdateValues(victim,2,"02 80 80 80 40");
            return updates.Count>0?updates.Last():BitConverter.ToUInt16(victim.World.CreationSnapshot().Last(v=>v.ViewId==2).Attributes["Health"]);
        }
        bool passed=false;
        try
        {
        foreach(var p in new[]{caster,victim,observer})
        {
            await LoadAbilitiesAsync(context,p,2,17,1006,33,57);
            await p.EnterWorldAsync();
        }
        caster.SendChat("?pvpflag on");await caster.WaitForViewUpdateAsync(2,OwnPvpFlagOn);
        victim.SendChat("?pvpflag on");await victim.WaitForViewUpdateAsync(2,OwnPvpFlagOn);
        await observer.WaitForViewNamedAsync(caster.Handle);await observer.WaitForViewNamedAsync(victim.Handle);
        string outcome=hit?"f1":"f2";
        string Pattern(ushort id)=>$"81 67 ?? ?? ?? ?? {outcome} 00 00 24 01 {Le((uint)id)}";
        var npc=await caster.WaitForViewNamedAsync("WinterFrost");await observer.WaitForViewNamedAsync("WinterFrost");
        int start=context.Server.DebugLog().Length;int isBefore=2000;
        Cast(caster,33,npc.ViewId);await caster.WaitForRpcAsync("80 ac 21 00");
        var npcLine=await caster.WaitForRpcAsync(Pattern(33),TimeSpan.FromSeconds(8));await observer.WaitForRpcAsync(Pattern(33));
        Check.That(context.Server.DebugLog()[start..].Contains("[FREECAST-VIRAL] ability=33 source=ViralCaster target=WinterFrost inputs=0/0"),"Normal80b9 NPC cast consumes modeled zero totals and explicit NPC neutral policy");
        Check.That(ViewUpdateValues(caster,2,"02 80 80 80 10").Any(v=>v<isBefore),"Normal cast IS cost remains paid for either outcome");
        if(hit)await caster.WaitUntilAsync(()=>context.Server.DebugLog()[start..].Contains("[ABILITY] 33 lands"),"NPC hit reaches ordinary damage executor",TimeSpan.FromSeconds(5));
        else
        {
            await Task.Delay(500);Check.That(!context.Server.DebugLog()[start..].Contains("[ABILITY] 33 lands"),"Deflection skips NPC landing effects");
            Check.Equal(BitConverter.ToUInt16(npc.Attributes["Health"]),ViewUpdateValues(caster,npc.ViewId,"04 80 80 80 c0").Last(),"Deflection effect carries unchanged NPC HP");
        }
        // Respect the actual shared VirusDamage1 timer; a different ability is still denied while it runs.
        await caster.WaitForRpcAsync("80 bd 01 aa 02 00 00 00 80 40 00",TimeSpan.FromSeconds(10));
        var enemyView=await caster.WaitForViewNamedAsync(victim.Handle);int healthBefore=CurrentHealth();start=context.Server.DebugLog().Length;
        Cast(caster,57,enemyView.ViewId);await caster.WaitForRpcAsync("80 ac 39 00");
        var playerLine=await caster.WaitForRpcAsync(Pattern(57),TimeSpan.FromSeconds(8));await victim.WaitForRpcAsync(Pattern(57));await observer.WaitForRpcAsync(Pattern(57));
        if(hit)await victim.WaitUntilAsync(()=>OwnHealth(victim)>0 && OwnHealth(victim)<healthBefore,"Legal PvP hit reaches ordinary damage executor",TimeSpan.FromSeconds(5));
        else {await Task.Delay(500);Check.Equal(healthBefore,CurrentHealth(),"Deflection preserves PvP HP");Check.That(!context.Server.DebugLog()[start..].Contains("[PVP] ViralCaster's"),"No post-deflect PvP landing");}
        Check.Equal(2,context.Server.DebugLog().Split('\n').Count(l=>l.Contains("[FREECAST-VIRAL]") && l.Contains("source=ViralCaster")),"Exactly one contest per normal legal recipient");
        Check.Equal(0,new[]{caster,victim,observer}.Sum(p=>p.World.Problems.Count),"Free-cast result/effect framing");
        passed=true;
        }
        finally
        {
            string stem=Path.Combine(Path.GetTempPath(),"mxo-freecast-viral-"+(hit?"hit":"deflect")+"-"+context.Database.Name);
            await File.WriteAllTextAsync(stem+"-runtime.log",context.Server.FullOutput()+"\n"+context.Server.DebugLog());
            await File.WriteAllTextAsync(stem+"-wire.json",JsonSerializer.Serialize(new{Passed=passed,Database=context.Database.Name,SourceAssembly=context.Server.SourceAssembly,SourceConfiguration=new DirectoryInfo(Path.GetDirectoryName(context.Server.SourceAssembly)!).Parent!.Name,SourceAssemblySha256=Convert.ToHexString(SHA256.HashData(await File.ReadAllBytesAsync(context.Server.SourceAssembly))),Actors=new[]{caster,victim,observer}.Select(p=>new{p.Handle,ReceivedRpcs=p.World.RpcSnapshot().Select(r=>Convert.ToHexString(r.Bytes)).ToArray(),ReceivedViewLists=p.World.ViewSnapshot().Select(Convert.ToHexString).ToArray()}),NativeRenderingProven=false},new JsonSerializerOptions{WriteIndented=true}));
            Console.WriteLine("Free-cast wire evidence: "+stem+"-wire.json");
        }
    }
}
