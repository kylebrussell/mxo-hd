using hds;

namespace HeadlessClient;
public static partial class Scenarios
{
    private static Task ConcentrationLoaded(ScenarioContext context)=>ConcentrationDuringDamage(context,true);
    private static Task ConcentrationControl(ScenarioContext context)=>ConcentrationDuringDamage(context,false);
    private static async Task ConcentrationDuringDamage(ScenarioContext context,bool loaded)
    {
        var caster=await context.AddPlayerAsync(new CharacterSeed("ConcentrateCaster"){Level=50,Organization=1,Health=1000,MaxHealth=1000,InnerStrength=2000,MaxInnerStrength=2000});
        var enemy=await context.AddPlayerAsync(new CharacterSeed("ConcentrateEnemy"){X=17200,Level=50,Organization=2,Health=1000,MaxHealth=1000,InnerStrength=2000,MaxInnerStrength=2000});
        await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id IN ({caster.CharId},{enemy.CharId})");
        await LoadAbilitiesAsync(context,caster,ConcentrationFixture.Abilities(loaded));await LoadAbilitiesAsync(context,enemy,ConcentrationFixture.Abilities(loaded));
        await caster.EnterWorldAsync();await enemy.EnterWorldAsync();
        await ConcentrationFixture.PrepareEnemyAsync(enemy);caster.SendChat("?pvpflag on");await caster.WaitForViewUpdateAsync(2,OwnPvpFlagOn);
        if(loaded)Check.That(caster.Received(PassiveRecord(628,564,30)).Count>0,"Loaded628 supplies exact native-value30 concentration");
        var target=await caster.WaitForViewNamedAsync(enemy.Handle);var victim=await enemy.WaitForViewNamedAsync(caster.Handle);
        // The damage source was Machinegun Fist Combo (261), which since ea415205e (#467) is admitted only on the live
        // interlock opponent. Any PvP damage event reaches AbilityCastInterrupts.OnDamage (PvpCombat.Damage), and the
        // through-chance uses integer loss/maximum, so a normal Logic Barrage (330: two-second cast, docs/ABILITY-TRANSMIT-CODE.md)
        // landing inside the four-second cast tests the same rule without an interlock.
        await PrepareFreeCastViralFixture(context,enemy,330);
        SelectStyle(enemy,CombatStyles.HackerStyle);
        await enemy.WaitForViewUpdateAsync(2,"02 80 80 80 80 80 10 ee 03 00 00");
        SelectStyle(caster,CombatStyles.HackerStyle);
        await caster.WaitForViewUpdateAsync(2,"02 80 80 80 80 80 10 ee 03 00 00");
        caster.SendRpc(ConcentrationFixture.InsidiousRequest(target));await caster.WaitForRpcAsync("80 ac 68 01");
        await Task.Delay(400);Cast(enemy,330,victim.ViewId);
        await caster.WaitUntilAsync(()=>System.Text.RegularExpressions.Regex.IsMatch(context.Server.DebugLog(),@"\[PVP\] ConcentrateEnemy's .+ lands on ConcentrateCaster for [1-9]"),"Actual wire damage during four-second cast",TimeSpan.FromSeconds(10));
        await caster.WaitUntilAsync(()=>context.Server.DebugLog().Contains("[CAST-INTERRUPT] 360 loss="),"Qualified damage invokes sourced concentration rule",TimeSpan.FromSeconds(8));
        Check.That(context.Server.DebugLog().Contains("through="+(loaded?90:75)+" roll=85"),"Same85 outcome differs only by loaded concentration");
        if(loaded)
        {
            await enemy.WaitForRpcAsync(ModPattern(360,157),TimeSpan.FromSeconds(10));
            Check.Equal(0,caster.Received("80 ad 68 01 00 00 02").Count,"Successful cast-through has no interruption packet");
        }
        else
        {
            await caster.WaitForRpcAsync("80 ad 68 01 00 00 02",TimeSpan.FromSeconds(8));
            await Task.Delay(5000);
            Check.Equal(0,enemy.Received(ModPattern(360,157)).Count,"Cancelled delayed effect never lands");
            Check.Equal(0,caster.Received("80 bd 01 68 01").Count,"Cancelled delayed cooldown never starts");
        }
        Check.Equal(0,caster.World.Problems.Count+enemy.World.Problems.Count,"Concentration cast lifecycle wire framing");
    }
    private static async Task ConcentrationArmedFixture(ScenarioContext context)
    {
        foreach(bool loaded in new[]{false,true})
        {
            string tag=loaded?"Loaded":"Control";
            var caster=await context.AddPlayerAsync(new CharacterSeed("ArmedCaster"+tag){Level=50,Organization=1,Health=1000,MaxHealth=1000,InnerStrength=2000,MaxInnerStrength=2000});
            var enemy=await context.AddPlayerAsync(new CharacterSeed("ArmedEnemy"+tag){X=17200,Level=50,Organization=2,Health=1000,MaxHealth=1000});
            await context.Database.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id IN ({caster.CharId},{enemy.CharId})");
            await LoadAbilitiesAsync(context,caster,ConcentrationFixture.Abilities(loaded));await LoadAbilitiesAsync(context,enemy,ConcentrationFixture.Abilities(false));
            await caster.EnterWorldAsync();await enemy.EnterWorldAsync();
            await ConcentrationFixture.PrepareEnemyAsync(enemy);caster.SendChat("?pvpflag on");await caster.WaitForViewUpdateAsync(2,OwnPvpFlagOn);
            var target=await caster.WaitForViewNamedAsync(enemy.Handle);int before=context.Server.DebugLog().Split("[CAST-INTERRUPT-QA] real self damage").Length;
            caster.SendChat("?combatdepth hurtme 100 next");await caster.WaitForTextAsync("Concentration damage armed: 100");
            await Task.Delay(1200);
            Check.Equal(before,context.Server.DebugLog().Split("[CAST-INTERRUPT-QA] real self damage").Length,"Arming before a cast cannot damage the actor");
            SelectStyle(caster,CombatStyles.HackerStyle);
            await caster.WaitForViewUpdateAsync(2,"02 80 80 80 80 80 10 ee 03 00 00");
            caster.SendRpc(ConcentrationFixture.InsidiousRequest(target));await caster.WaitForRpcAsync("80 ac 68 01");
            await caster.WaitUntilAsync(()=>context.Server.DebugLog().Split("[CAST-INTERRUPT-QA] real self damage").Length==before+1,
                "One-shot chat arm invokes real damage during actual next360 cast",TimeSpan.FromSeconds(8));
            Check.That(context.Server.DebugLog().Contains("loss=100 concentration="+(loaded?30:0)+" through="+(loaded?90:75)+" roll=85"),"Actual fixture damage uses existing interrupt-only roll");
            if(loaded)
            {
                await enemy.WaitForRpcAsync(ModPattern(360,157),TimeSpan.FromSeconds(10));
                Check.Equal(0,caster.Received("80 ad 68 01 00 00 02").Count,"Loaded cast survives actual fixture damage");
            }
            else
            {
                await caster.WaitForRpcAsync("80 ad 68 01 00 00 02",TimeSpan.FromSeconds(8));await Task.Delay(4500);
                Check.Equal(0,enemy.Received(ModPattern(360,157)).Count,"Cancelled armed cast never lands effect");
                Check.Equal(0,caster.Received("80 bd 01 68 01").Count,"Cancelled armed cast starts no cooldown");
            }
            Check.Equal(before+1,context.Server.DebugLog().Split("[CAST-INTERRUPT-QA] real self damage").Length,"Armed damage fires once only");
            Check.Equal(0,caster.World.Problems.Count+enemy.World.Problems.Count,"Armed fixture wire parsing");
            Console.WriteLine("  armed fixture "+tag+": normal360, real100 damage, through="+(loaded?90:75)+", roll85, expected cancellation/landing checked");
        }
    }

}
