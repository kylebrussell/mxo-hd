using System;
using hds.shared;
namespace hds
{
    /// <summary>Disposable combat fixtures. Every entry checks the dev flag, including direct callers.</summary>
    public static class CombatDepthDev
    {
        public const string ConePositionMode = "MXO_DUAL_SMG_CONE_POSITION";

        public static string Run(WorldClient caller, string[] args)
        {
            if (Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS") != "1") return "Combat depth requires MXO_DEV_COMMANDS=1.";
            string command = args.Length > 0 ? args[0] : "";
            if (command == "foundations-sight") return CombatFoundationsQa.Setup(caller, "sight");
            if (command == "foundations-sight-pick" || command == "sp") return CombatFoundationsQa.Setup(caller, "sight-pick");
            if (command == "foundations-sight-far") return CombatFoundationsQa.Setup(caller, "sight-far");
            if (command == "foundations-sight-blocked" || command == "sb") return CombatFoundationsQa.Setup(caller, "sight-blocked");
            if (command == "gf") return CombatFoundationsQa.Setup(caller, "gun-far");
            if (command == "foundations-cone") return CombatFoundationsQa.Setup(caller, "cone");
            if (command == "foundations-detonate") return CombatFoundationsQa.Setup(caller, "detonate");
            if (command == "foundations-viral") return CombatFoundationsQa.Setup(caller, "viral");
            if (command == "foundations-viral-peer") return CombatFoundationsQa.Setup(caller, "viral-peer");
            if (command == "cip") return CombatFoundationsQa.Setup(caller, "code-infection");
            if ((command == "k0" || command == "k75") && args.Length == 1 &&
                Environment.GetEnvironmentVariable("MXO_KNIFE_FIXED_DAMAGE_QA") == "1")
                return CombatFixtureWeapons.ResetDummy(caller, resistanceStat: command == "k75" ? (ushort)1033 : (ushort)0);
            if (command == "fixture-weapon" || command == "w") return CombatFixtureWeapons.Set(caller, args.Length == 2 ? args[1] : "");
            if (command == "fixture-disengage" || command == "stop") return CombatFixtureWeapons.Disengage(caller);
            if (command == "rb" && args.Length == 1) return CombatFixtureWeapons.ArmRifleEscapeWin(caller);
            if (command == "ma" && args.Length == 2 && ushort.TryParse(args[1], out var martial))
                return CombatFixtureWeapons.PrepareMartialDummy(caller, martial, armor: false);
            if (command == "aw" && args.Length == 2 && ushort.TryParse(args[1], out var aikido))
                return CombatFixtureWeapons.ArmAikidoControlWin(caller, aikido);
            if (command == "zw" && args.Length == 2 && ushort.TryParse(args[1], out var zen))
                return CombatFixtureWeapons.ArmZenControlWin(caller, zen);
            if (command == "ma75" && args.Length == 1)
                return CombatFixtureWeapons.PrepareMartialDummy(caller, 0, armor: true);
            if (command == "beltblind" && args.Length == 1) return InvisibilityBeltQa.BlindWatcher(caller);
            if (command == "vw" && args.Length == 1) return CombatFixtureWeapons.ArmVanishWin(caller);
            if (command == "pww" && args.Length == 1) return CombatFixtureWeapons.ArmPistolWhipWin(caller);
            if (command == "pw" && args.Length == 1) return CombatFixtureWeapons.ArmPistolWhipLoss(caller);
            if ((command == "a0" || command == "a75") && args.Length == 1 &&
                Environment.GetEnvironmentVariable("MXO_KI_AREA_QA") == "1")
                return CombatFixtureWeapons.ResetDummy(caller, addPhysicalResistance: command == "a75");
            if (command == "fixture-reset-ballistic-resisted") return CombatFixtureWeapons.ResetDummy(caller, resistanceStat: 181);
            if (command == "fixture-reset") return CombatFixtureWeapons.ResetDummy(caller);
            if (command == "fixture-reset-resisted") return CombatFixtureWeapons.ResetDummy(caller, addPhysicalResistance: true);
            if (command == "fixture-reset-thrown-resisted") return CombatFixtureWeapons.ResetDummy(caller, resistanceStat: 1033);
            if (command == "cone-position" && args.Length == 1)
            {
                uint character = caller.playerData.getCharID();
                if (Environment.GetEnvironmentVariable(ConePositionMode) != "1" || character != 6113 ||
                    !QaLoadout.Allowed(Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS"),
                        Store.config?.dbParams?.DatabaseName, character, caller.playerData.getOnWorld(), caller.playerData.isDead))
                    return "Cone position requires the disposable QAOther fixture.";

                double x = 0, y = 0, z = 0;
                NumericalUtils.LtVector3dToDoubles(caller.playerInstance.Position.getValue(), ref x, ref y, ref z);
                return FormattableString.Invariant($"Cone position ({x:R},{y:R},{z:R})");
            }
            if (command == "rejuvenate-maxima")
            {
                var database = Store.config?.dbParams?.DatabaseName;
                if (Environment.GetEnvironmentVariable("MXO_HEALTH_PARITY_QA") != "1" ||
                    database == null || !database.StartsWith("mxotest_", StringComparison.Ordinal) ||
                    caller.playerData.getCharID() != 6111 || !caller.playerData.getOnWorld())
                    return "Rejuvenate maxima are available for the disposable QAFriend fixture.";
                ushort hp = NumericalUtils.ByteArrayToUint16(caller.playerInstance.MaxHealth.getValue(), 1);
                return $"Rejuvenate maxima HP={hp} IS={AbilityHandler.MaxInnerStrength(caller)}";
            }
            if (command == "offbalance") return CombatDepthOffBalance.Run(caller,args);
            if (command == "aerial-immune" && args.Length == 1) return StarterInterlockControlQa.HoldPistolAerialImmunity(caller);
            if (command == "control-karate" && args.Length == 1) return MartialPlayerControlQa.LoadKarate(caller);
            if (command == "stagger") return CombatDepthStagger.Run(caller,args);
            if (command == "mobius") return MobiusCodeQa.Run(caller,args);
            if (command == "hurtme") return ConcentrationDamageQa.Run(caller,args);
            if (command == "specialattack" || command == "totals") return TypedAttackDiagnostic.Run(caller,args);
            if (command == "initiative" && args.Length==1) return InterlockInitiative.Diagnostic(caller);
            if (command == "specialdefense")
            {
                // Paired seeded production contests; fixture-only. No live round's RNG or health is changed.
                var move = new AbilityItem(); move.setAbilityID(281);
                int defence = AbilityStats.SpecialDefense(caller, move), hits = 0;
                var rng = new Random(731);
                for (int i = 0; i < 1000; i++)
                    if (CombatInterlock.RollHit(rng, CombatTactic.Speed, 50, CombatTactic.Speed, 50,
                        out _, out _, CombatTacticType.Normal, 0, defence)) hits++;
                ushort before = PvpCombat.HealthOf(caller);
                if (before <= hits) return "Special defence diagnostic requires more than 1000 HP (use ?health 5000).";
                PvpCombat.Damage(caller, hits);
                return "Special defence 281 stat1011 total " + defence + "; seeded landed " + hits + "/1000; diagnostic HP " + before + "->" + PvpCombat.HealthOf(caller) + ".";
            }
            if (command == "daze") return CombatDepthDaze.Run(caller, args);
            if (command == EnrageRetargetQa.Command && args.Length == 1) return EnrageRetargetQa.Hold(caller);
            if (command == "empweakness" && args.Length == 3 && (args[1] == "on" || args[1] == "off") &&
                ushort.TryParse(args[2],out ushort empHealth) && empHealth > 0)
                return AbilityEmpBlast.Fixture(caller,args[1] == "on",empHealth);
            if (command == "empweakness" && args.Length == 2 && (args[1] == "on" || args[1] == "off"))
                return AbilityEmpBlast.Fixture(caller,args[1] == "on");
            if (command == "determination" && args.Length == 2 && int.TryParse(args[1], out int value) && value >= 0 && value <= 1000)
            {
                var subject = TimedEffects.ForPlayer(caller);
                TimedEffects.RemoveParent(subject, 1102);
                if (value > 0) TimedEffects.Apply(subject, new TempMods.Effect { Ability = 1102, Mods = new[] {
                    new TempMods.Mod { Kind = TempMods.KindStat, Proc = TempMods.Proc.Stat, Target = 575,
                        MinValue = value, MaxValue = value, Seconds = 300 } } }, TimeUtils.GetSimTimeSeconds());
                return "Combat depth Determination " + AbilityControlDurations.Determination(caller) + " (known totals, capped).";
            }
            if (command == "sightgap" || command == "sightclear")
            {
                if (caller.playerData.getDistrictId() != 1) return "Sight fixture requires Slums district1.";
                if (caller.playerInstance.OrganizationID.getValue()[0] == 0) return "Sight fixture requires an organisation (use ?org 1).";
                CombatManager.GetHandler(caller).LeaveOtherFights();
                MissionStaging.Teleport(caller,23828.3,1295,13984.9);
                caller.playerInstance.YawInterval.setValue((byte)0);
                caller.messageQueue.addObjectMessage(ServerPackets.BuildSelfPositionHandoff(0,23828.3f,1295,13984.9f,CombatHandler.CombatStartTime()),false);
                var bot = DuelBot.Summon(caller,DuelBot.Mode.Pvp);
                bot.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(
                    command == "sightgap" ? 23540.7 : 23828.3,1295,command == "sightgap" ? 15548.3 : 14184.9));
                DelayedActions.AfterFor(bot,3,()=>Stealth.Begin(bot,Stealth.Defs[Stealth.SneakGrantAbility],0));
                return "Combat depth " + command + ": face north/yaw0; level0 Sneak bot starts in 3 seconds. " + EyeLineState(23828.3,1295,13984.9,
                    command == "sightgap" ? 23540.7 : 23828.3,1295,command == "sightgap" ? 15548.3 : 14184.9);
            }
            if (command == "roomwall" || command == "roomopen")
            {
                // research probe of the installed client (docs/COMBAT-DEPTH.md): one mission building (mission_safe_anchors.csv,
                // Slums sector 311, interior region 15, floor 2400), the same standing point for both. roomwall: 6.6 m to a
                // point behind an interior wall; roomopen: 8.4 m across the room, nothing loaded from 35 to 215 units above
                // the floor or 0.5-1 m to either side.
                bool open = command == "roomopen";
                const double fromX = 66136.8, fromY = 2495, fromZ = -86868.5;
                double toX = open ? 66333.1 : 65697.6, toY = 2495, toZ = open ? -87682.5 : -87364.3;
                if (caller.playerData.getDistrictId() != 1) return "Interior sight fixture requires Slums district1.";
                if (caller.playerInstance.OrganizationID.getValue()[0] == 0) return "Interior sight fixture requires an organisation (use ?org 1).";
                CombatManager.GetHandler(caller).LeaveOtherFights();
                MissionStaging.Teleport(caller,fromX,fromY,fromZ);
                byte yaw = MobAggro.YawTowards(fromX,fromZ,toX,toZ);
                caller.playerInstance.YawInterval.setValue(yaw);
                caller.messageQueue.addObjectMessage(ServerPackets.BuildSelfPositionHandoff(yaw,(float)fromX,(float)fromY,(float)fromZ,CombatHandler.CombatStartTime()),false);
                var bot = DuelBot.Summon(caller,DuelBot.Mode.Pvp);
                bot.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(toX,toY,toZ));
                DelayedActions.AfterFor(bot,3,()=>Stealth.Begin(bot,Stealth.Defs[Stealth.SneakGrantAbility],0));
                return "Combat depth " + command + ": facing the bot (yaw" + yaw + "); level0 Sneak bot starts in 3 seconds. " +
                    EyeLineState(fromX,fromY,fromZ,toX,toY,toZ);
            }
            if (command == "eyeblock" || command == "eyegap")
            {
                // research probes against the installed client (docs/COMBAT-DEPTH.md), both ends outdoors in Slums sector 328.
                // eyeblock: 10.6 m with a continuous floor path, but a billboard crosses the eye line.
                // eyegap: 8.4 m across a 1.3 m nav-mesh hole with nothing loaded from 35 to 345 units above the floor,
                // or 1-2 m to either side: the floor path blocks, the eye line is open.
                bool gap = command == "eyegap";
                double fromX = gap ? 11535.1 : 12864.9, fromY = 895, fromZ = gap ? -4889.6 : -5039.4;
                double toX = gap ? 12371.3 : 13843.4, toY = 895, toZ = gap ? -4996.0 : -5446.9;
                if (caller.playerData.getDistrictId() != 1) return "Eye-line fixture requires Slums district1.";
                if (caller.playerInstance.OrganizationID.getValue()[0] == 0) return "Eye-line fixture requires an organisation (use ?org 1).";
                CombatManager.GetHandler(caller).LeaveOtherFights();
                MissionStaging.Teleport(caller,fromX,fromY,fromZ);
                byte yaw = MobAggro.YawTowards(fromX,fromZ,toX,toZ);
                caller.playerInstance.YawInterval.setValue(yaw);
                caller.messageQueue.addObjectMessage(ServerPackets.BuildSelfPositionHandoff(yaw,(float)fromX,(float)fromY,(float)fromZ,CombatHandler.CombatStartTime()),false);
                var bot = DuelBot.Summon(caller,DuelBot.Mode.Pvp);
                bot.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(toX,toY,toZ));
                DelayedActions.AfterFor(bot,3,()=>Stealth.Begin(bot,Stealth.Defs[Stealth.SneakGrantAbility],0));
                return "Combat depth " + command + ": facing the bot (yaw" + yaw + "); level0 Sneak bot starts in 3 seconds. " +
                    EyeLineState(fromX,fromY,fromZ,toX,toY,toZ);
            }
            if (command == "stun")
            {
                var bot = DuelBot.Summon(caller, DuelBot.Mode.Wait); bot.playerInstance.Level.setValue((byte)5);
                TimedEffects.RemoveParent(TimedEffects.ForPlayer(caller), TempMods.ControlImmunityTimerAbility);
                if (TempMods.TryGet(315, out var effect)) TimedEffects.Apply(TimedEffects.ForPlayer(caller), effect,
                    TimeUtils.GetSimTimeSeconds(), bot, "DuelBot");
                return "Combat depth level 5 stun applied; immunity 14 seconds.";
            }
            if (command == "debuff")
            {
                var bot = DuelBot.Summon(caller, DuelBot.Mode.Wait); bot.playerInstance.Level.setValue((byte)50);
                if (TempMods.TryGet(476, out var effect)) TimedEffects.Apply(TimedEffects.ForPlayer(caller), effect,
                    TimeUtils.GetSimTimeSeconds(), bot, "DuelBot");
                return "Combat depth cleansable debuff 476 applied (40 s).";
            }
            if (command == "cast" && args.Length == 2 && ushort.TryParse(args[1], out ushort ability) && AbilityCatalog.Find(ability) != null)
            {
                var packet = new PacketContent(); packet.AddUint16(ability, 1); packet.AddUint16(caller.playerData.currentSelectedTargetViewId, 1);
                byte[] bytes = packet.ReturnFinalPacket(); new AbilityHandler().ProcessAbility(ref bytes);
                return "Combat depth cast requested " + ability + ".";
            }
            if(command=="shieldstatus")
            {
                var target=PvpCombat.PlayerInView(caller,caller.playerData.currentSelectedTargetViewId);
                var self=PvpCombat.SubjectOf(caller);
                string report="Stealth shield casterOrg="+self.Organization+" casterFlag="+self.PvpFlag+
                    (target==null?" target missing":" target="+TimedEffects.PlayerName(target)+" targetOrg="+PvpCombat.SubjectOf(target).Organization+
                    " targetFlag="+target.playerData.pvpFlag+" PvP="+PvpCombat.Check(caller,target)+" evasion="+EvasionShield.HasState(target));
                Output.WriteDebugLog("[STEALTH-FREE] "+report);return report;
            }
            if (command == "status")
            {
                Mob selected=AbilityTargets.FindMob(caller,caller.playerData.currentSelectedTargetViewId,out _);
                return selected == null ? "No selected NPC." : "Combat depth combatants " + selected.CombatantCount + ", HP " + selected.getHealthC() + ".";
            }
            if (command == "wound" && (args.Length == 1 || args.Length == 2 && int.TryParse(args[1], out int woundPercent) &&
                woundPercent >= 1 && woundPercent <= 99))
                return MobHealthRegen.Wound(caller, args.Length == 2 ? int.Parse(args[1]) : 50);
            if (command == "join")
            {
                Mob mob = AbilityTargets.FindMob(caller, caller.playerData.currentSelectedTargetViewId, out _);
                if (mob == null || mob.getIsDead() || mob.isFriendly) return "Select a live hostile NPC first.";
                WorldClient bot = DuelBot.Summon(caller, DuelBot.Mode.Wait);
                DelayedActions.AfterFor(bot, 3, () => {
                    var view = bot.viewMan.GetViewForEntityAndGo(mob.getEntityId(), NumericalUtils.ByteArrayToUint16(mob.getGoId(), 1));
                    if (!view.viewCreated) { new ServerPackets().SpawnMobView(bot,mob,view); view.viewCreated=true; }
                    var packet = new PacketContent(); packet.AddUint16(view.ViewID,1); packet.AddUint16((ushort)view.spawnId,1);
                    packet.AddByte(0); packet.AddByte(0x6b); byte[] bytes=packet.ReturnFinalPacket();
                    CombatManager.GetHandler(bot).ProcessRequestCloseCombat(ref bytes);
                });
                return "Combat depth DuelBot joins selected NPC in 3 seconds.";
            }
            if (command == "off")
            {
                TimedEffects.RemoveParent(TimedEffects.ForPlayer(caller),1102); DuelBot.Dismiss(caller);
                return "Combat depth fixture removed.";
            }
            return "?combatdepth determination <0..1000> | stun | daze [1..60 seconds] | cast <ability> | join | status | wound [1..99] | shieldstatus | specialdefense | sightgap | sightclear | eyeblock | eyegap | roomwall | roomopen | off";
        }

        /// <summary>
        /// Loads the fixture's sectors now, so the first detection pass already has them, and reports what stealth
        /// detection will decide (CombatSight.Check), with the eye line and floor path that lead there.
        /// </summary>
        private static string EyeLineState(double x, double y, double z, double tx, double ty, double tz)
        {
            string floor = NavMesh.HasSightPath(1, x, y, z, tx, ty, tz) ? "clear" : "blocked";
            string state;
            if (!ClientGeometry.Available) state = "Sight " + floor + ": no client geometry (MXO_INSTALL unset), floor path " + floor + ".";
            else
            {
                bool? eye = ClientGeometry.Clear(1, x, y + CombatSight.EyeAbovePosition, z, tx, ty + CombatSight.EyeAbovePosition, tz, wait: true);
                bool indoors = CombatSight.Indoors(1, x, y, z) || CombatSight.Indoors(1, tx, ty, tz);
                bool uncovered = !CombatSight.Covered(1, x, y, z) || !CombatSight.Covered(1, tx, ty, tz);
                string decided = CombatSight.Check(1, x, y, z, tx, ty, tz) == CombatSight.Result.Clear ? "clear" : "blocked";
                state = "Sight " + decided + ": eye line " + (eye == true ? "clear" : eye == false ? "blocked" : "unknown") +
                    ", floor path " + floor + (uncovered && eye != false
                        ? "; an end is indoors where no interior geometry is loaded, so the floor path decides."
                        : indoors ? "; interior geometry loaded." : ".");
            }
            Output.WriteDebugLog("[SIGHT] fixture " + state);
            return state;
        }
    }
}
