namespace HeadlessClient;

public static partial class Scenarios
{
    // Machinegun Fist Combo (261) is a Kung Fu Master special admitted only on the live interlock opponent
    // (KungFuMasterSpecials.TryRefuse, ea415205e, #467); outside a fight it is refused with 24 InvalidTarget. In the
    // fight it becomes the next move and lands through AbilityTargets.Land when its round's roll wins, so a press whose
    // round is lost is pressed again.
    private static async Task LandInterlockSpecialAsync(ScenarioContext context, HeadlessPlayer player, ushort ability,
        ViewCreation target, string landed, string what)
    {
        int before = context.Server.DebugLog().Split(landed).Length;
        DateTime deadline = DateTime.UtcNow + TimeSpan.FromSeconds(120);
        while (context.Server.DebugLog().Split(landed).Length == before)
        {
            Check.That(DateTime.UtcNow < deadline, what + " within 120 s of interlock rounds");
            int rounds = player.Received("45").Count;
            Cast(player, ability, target.ViewId);
            await player.WaitUntilAsync(() => context.Server.DebugLog().Split(landed).Length > before || player.Received("45").Count >= rounds + 2,
                what + " resolves within two rounds", TimeSpan.FromSeconds(15));
        }
        Check.That(!context.Server.DebugLog().Contains("Denied " + ability), what + ": admitted on the interlock opponent");
    }

    private static async Task BuffDispelProcNpc(ScenarioContext context)
    {
        var caster=await context.AddPlayerAsync(NearNpc("NpcProcCaster") with {InnerStrength=2000,MaxInnerStrength=2000,Health=5000,MaxHealth=5000});
        await LoadAbilitiesAsync(context,caster,133);
        await caster.EnterWorldAsync();
        var view=await caster.WaitForViewNamedAsync("WinterFrost");
        SelectStyle(caster,133);
        await caster.WaitForViewUpdateAsync(2,"02 80 80 80 80 80 10 85 00 00 00");
        caster.SendRpc($"40 {HandleOf(view)} 01 6b");await caster.WaitForRpcAsync("46");
        bool skipped=false;
        for(int attempt=0;attempt<8;attempt++)
        {
            int failures=caster.Received("81 67 ?? ?? ?? ?? 97 01 00 c6").Count;
            await LandInterlockSpecialAsync(context,caster,261,view,"261 lands on view","Normal261 lands on NPC");
            await Task.Delay(500);
            if(caster.Received("81 67 ?? ?? ?? ?? 97 01 00 c6").Count==failures) {skipped=true;break;}
            await Task.Delay(10500);
        }
        Check.That(skipped,"NPC no-upgrade failure output is skipped when261 does not proc");
        caster.SendRpc("44 00");
        Check.Equal(0,caster.World.Problems.Count,"NPC dispel proc protocol");
    }

    // Real 80 b9 dispatch in the interlock: a landed 261 may leave an upgrade intact.
    // Deterministic unit tests cover both sides and the exact 0.2 boundary; this bounded
    // smoke test never changes production RNG or adds a dev chance override.
    private static async Task BuffDispelProcPvp(ScenarioContext context)
    {
        var caster = await context.AddPlayerAsync(new CharacterSeed("ProcCaster") { Level=50, Organization=1, InnerStrength=2000, MaxInnerStrength=2000, Health=10000, MaxHealth=10000 });
        var target = await context.AddPlayerAsync(new CharacterSeed("ProcTarget") { X=17120, Level=50, Organization=2, Health=10000, MaxHealth=10000 });
        await LoadAbilitiesAsync(context,caster,133);
        await caster.EnterWorldAsync(); await target.EnterWorldAsync();
        foreach(var player in new[]{caster,target}) { player.SendChat("?pvpflag on"); await player.WaitForViewUpdateAsync(2,OwnPvpFlagOn); }
        var view = await caster.WaitForViewNamedAsync(target.Handle);
        var casterView = await target.WaitForViewNamedAsync(caster.Handle);
        // Combat Evasion is a removable upgrade and needs no shield that might deny the opening.
        const ushort upgrade = 110;
        Cast(target,upgrade); await target.WaitForRpcAsync(ModPattern(upgrade,520));
        SelectStyle(caster,133);
        await caster.WaitForViewUpdateAsync(2,"02 80 80 80 80 80 10 85 00 00 00");
        caster.SendRpc($"40 {HandleOf(view)} 01 6b");
        await caster.WaitForRpcAsync($"46 {HandleOf(view)} 01");
        await target.WaitForRpcAsync($"46 {HandleOf(casterView)} 01");
        bool skipped=false;
        for(int attempt=0;attempt<8;attempt++)
        {
            int off=target.Received(ModPattern(upgrade,520,true)).Count;
            await LandInterlockSpecialAsync(context,caster,261,view,"MachinegunFistComboAbility lands on ProcTarget","Normal Machinegun Fist Combo lands");
            await Task.Delay(500);
            if(target.Received(ModPattern(upgrade,520,true)).Count==off) { skipped=true; break; }
            await Task.Delay(15500);
            Cast(target,upgrade); await target.WaitForRpcAsync(ModPattern(upgrade,520));
        }
        Check.That(skipped,"A landed261 skips its20% dispel proc within eight attempts");
        caster.SendRpc("44 00");
        await PrepareFreeCastViralFixture(context,caster,324);
        Cast(caster,324,view.ViewId);
        await target.WaitForRpcAsync(ModPattern(upgrade,520,true),TimeSpan.FromSeconds(10));
        Check.That(context.Server.DebugLog().Contains("324 removes buff 110 from ProcTarget"),"Unqualified Delete Upgrade still removes the surviving upgrade");
        Check.Equal(0,caster.World.Problems.Count+target.World.Problems.Count,"Proc-qualified dispel protocol");
    }

    /// <summary>Hostile fields, viruses and effect removal between players under PvP rules.</summary>
    private static async Task HostileFieldsPvp(ScenarioContext context)
    {
        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("FieldHacker") { Level = 50, Organization = 1 },
            new CharacterSeed("FieldVictim") { X = 17320, Level = 50, Organization = 2, Health = 1000, MaxHealth = 1000 },
            new CharacterSeed("FieldBystander") { X = 17420, Level = 50, Organization = 2, Health = 1000, MaxHealth = 1000 });
        var caster = players[0]; var victim = players[1]; var bystander = players[2];
        foreach (var target in new[] { victim, bystander })
        {
            target.SendChat("?pvpflag on");
            await target.WaitForViewUpdateAsync(2, OwnPvpFlagOn);
        }
        var victimView = await caster.WaitForViewNamedAsync("FieldVictim");
        await caster.WaitForViewNamedAsync("FieldBystander");

        // Fumble Field: radius 8 around the target, so the bystander one metre away is caught too
        // 324, 350, 361 and 476 with their owned prerequisite closures (ee9cf9c09, #212) need 110 memory, over the level-50
        // 100 (#206), so each is loaded just before its cast; the fixture archives what the next load no longer needs.
        await PrepareFreeCastViralFixture(context,caster,361);
        // The selected virus fields need the active Hacker Style (f3000a700); Hacker Style (1006) is one of every closure here.
        SelectStyle(caster, hds.CombatStyles.HackerStyle);
        await caster.WaitForViewUpdateAsync(2, "02 80 80 80 80 80 10 ee 03 00 00");
        Cast(caster, 361, victimView.ViewId);
        await victim.WaitForRpcAsync(ModPattern(361, 524), TimeSpan.FromSeconds(10));
        await bystander.WaitForRpcAsync(ModPattern(361, 1032), TimeSpan.FromSeconds(10));
        await victim.WaitForRpcAsync("81 67 ?? ?? ?? ?? 18 00 00 c4"); // "%2s's %1z disarmed you!" (0xc4000018)

        // Delete Upgrade removes the bystander's buff, never the bystander's debuffs. It runs straight after Fumble Field so
        // that field's 35 s debuff is still on the bystander after the per-cast loads.
        await PrepareFreeCastViralFixture(context,caster,324);
        Cast(bystander, 327);
        await bystander.WaitForRpcAsync(ModPattern(327, 172), TimeSpan.FromSeconds(10));
        var bystanderView = await caster.WaitForViewNamedAsync("FieldBystander");
        await Task.Delay(500);
        Cast(caster, 324, bystanderView.ViewId);
        await bystander.WaitForRpcAsync(ModPattern(327, 172, true), TimeSpan.FromSeconds(10));
        Check.That(context.Server.DebugLog().Contains("324 removes buff 327 from FieldBystander"), "Delete Upgrade removes the buff");
        Check.Equal(0, bystander.Received(ModPattern(361, 1032, true)).Count, "Delete Upgrade leaves the Fumble Field debuff");

        // Code Infection 1.0: 100 over 30 s (times the caster's viral influence), ticks every 2.5 s
        await Task.Delay(500);
        await PrepareFreeCastViralFixture(context,caster,350);
        Cast(caster, 350, victimView.ViewId);
        await victim.WaitForRpcAsync(ModPattern(350, 1157), TimeSpan.FromSeconds(10));
        await victim.WaitForRpcAsync("81 67 ?? ?? ?? ?? 1a 00 00 c6"); // "%2s's %1z infects you!"
        await caster.WaitUntilAsync(() => context.Server.DebugLog().Contains("350 ticks on FieldVictim for "),
            "Code Infection ticks on the player", TimeSpan.FromSeconds(10));

        // Destroy Health lowers the victim's maximum health by the stored 520
        await Task.Delay(500);
        await PrepareFreeCastViralFixture(context,caster,476);
        Cast(caster, 476, victimView.ViewId);
        await victim.WaitForRpcAsync(ModPattern(476, 106), TimeSpan.FromSeconds(10));
        await caster.WaitUntilAsync(() => context.Server.DebugLog().Contains("476 on FieldVictim"), "Destroy Health lands", TimeSpan.FromSeconds(5));

        // Negative Condition Sweep 2.0 on oneself: a 25 s pulse record, then periodic removal of debuffs only
        Cast(victim, 424);
        await victim.WaitForRpcAsync(ModPattern(424, 424), TimeSpan.FromSeconds(10));
        Check.Equal(0, caster.World.Problems.Count + victim.World.Problems.Count + bystander.World.Problems.Count,
            "Hostile field protocol");
    }

    /// <summary>Miasma 1.0's toggled aura and Plague Zone 1.0 against NPCs.</summary>
    private static async Task HostileFieldsNpc(ScenarioContext context)
    {
        var caster = await context.AddPlayerAsync(NearNpc("AuraHacker") with { InnerStrength = 200 });
        await LoadAbilitiesAsync(context, caster, 2, 17, 38, 40, 45, 52, 57, 58, 60, 61, 67, 75, 77, 95, 97, 98, 327, 398, 400, 1006);
        await caster.EnterWorldAsync();
        var frost = await caster.WaitForViewNamedAsync("WinterFrost");
        Cast(caster, 61);
        await caster.WaitForRpcAsync("80 bd 05 3d 00 00 00 00 00 00 01", TimeSpan.FromSeconds(10));
        await caster.WaitUntilAsync(() => context.Server.DebugLog().Contains("[EFFECTS] 701 on WinterFrost: Stat"),
            "Miasma pulse debuffs the nearby NPC", TimeSpan.FromSeconds(10));
        await caster.WaitUntilAsync(() => context.Server.DebugLog().Split('\n').Count(l => l.Contains("[AURA] 61 pulse 701")) >= 2,
            "The aura pulses again after its interval", TimeSpan.FromSeconds(10));
        await Task.Delay(1000);
        Cast(caster, 61);
        await caster.WaitForRpcAsync("80 bd 05 3d 00 00 00 00 00 00 00", TimeSpan.FromSeconds(5));
        Check.That(context.Server.DebugLog().Contains("[AURA] 61 off"), "Using the aura again switches it off");

        SelectStyle(caster, hds.CombatStyles.HackerStyle); // Plague Zone (400) now needs the active Hacker Style
        Cast(caster, 400, frost.ViewId);
        // With the now-required Hacker Style active, its viral influence joins the profile: 59 scales to 83 over 15 s.
        await caster.WaitUntilAsync(() => context.Server.DebugLog().Contains("[EFFECTS] 400 on WinterFrost: Dot 1157 83 15 s"),
            "Plague Zone snapshots the full profile with Hacker Style: 59 scales to 83", TimeSpan.FromSeconds(12));
        await caster.WaitUntilAsync(() => context.Server.DebugLog().Contains("400 ticks on WinterFrost for 14"),
            "Plague Zone ticks int(83 / 15 x 2.5 + .5)", TimeSpan.FromSeconds(12));
        Check.Equal(0, caster.World.Problems.Count, "Hostile aura protocol");
    }
}
