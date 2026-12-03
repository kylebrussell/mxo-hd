using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;

using hds.shared;

namespace hds
{
    /// <summary>A phase's mission object, spawned for one player.</summary>
    public class MissionObjectState
    {
        public MissionObjectDef def;
        public StaticWorldObject spot;  // the furniture or spawner it's bound to
        public UInt16 goid;
        // The saved GO identifies the selected source and its audited placement.
        public ushort PresentationGoid => string.Equals(def?.kind, "Phone", StringComparison.OrdinalIgnoreCase)
            ? MissionSites.PhoneGoId : goid;
        public UInt64 entity;
        internal Func<MissionComputerAnchors.Pose> FurniturePresentation; // Validated current V3 only; never serialized.
        public MissionOpenFloorPlacement OpenFloor; // null for untouched legacy objects
        public bool lootOpen;           // a Search window is showing
        public bool putOpen;            // the empty Put container window is showing
        public UInt32 shownState;       // a computer's CurrentState as the client last had it
        public bool unlockedOnce;       // a locked object's lock was picked (it spawns again unlocked)
    }

    /// <summary>
    /// Sets up a generated phase: picks a site from the world's mission markup (MissionSites), places the phase's NPCs on its
    /// NPC spawners, spawns its hostiles and objects, and sets its waypoint to the floor's elevator door. Also walks
    /// escorted NPCs after the player, and offers the elevator ride retail's operator offered (ID_OPERATOR_MISSION_ELEVATOR).
    /// </summary>
    public static partial class MissionStaging
    {
        /// <summary>"I've hacked into the elevator control system. Do you want me to send you to the right floor?"</summary>
        public const UInt32 StringElevatorOffer = 0x600000E2;
        public const UInt32 StringYes = 0x02000007, StringNo = 0x02000000;

        internal const UInt64 EntityBase = 987000000000UL;

        /// <summary>The MissionKey element retail's mission containers carried.</summary>
        public const byte ContainerElement = 0xff;
        private const double FollowDistance = 200, FollowStep = 400, FollowSnap = 3000;

        private static readonly Dictionary<string, (string handle, string[] rsi, UInt32 weapon)> Enemies =
            new Dictionary<string, (string, string[], UInt32)>(StringComparer.OrdinalIgnoreCase)
            {
                // Appearances and weapons from the captures (The Internuncio) and the world's mob data
                { "Merovingian", ("Exile Soldier", new[] { "c6020058", "c5020058", "ca020058" }, 2568) },
                // Machines: retail's own city machine programs. "Accelerated Machine" wore 6801004e and 3600004e in its
                // International spawns (mob_parsed.csv), the Agents' look the story's "imposter Agents" copy. The ZeroOne
                // robot 8f080058 used before appears in retail only in district 15 (medium02); the stock client draws
                // nothing for it on a Slums mission floor and refuses it as a target ("Not a valid target.").
                { "Machines", ("Machine Program", new[] { "6801004e", "3600004e" }, 2568) },
                { "Zion", ("Zion Soldier", new[] { "60010058" }, 2564) }
            };

        /// <summary>The looks a phase's generated enemy of this side can wear (empty for an unknown side).</summary>
        internal static IReadOnlyList<string> EnemyLooks(string enemy) =>
            Enemies.TryGetValue(enemy ?? "", out var template) ? template.rsi : Array.Empty<string>();

        private static readonly Dictionary<string, UInt16> ObjectGoids = new Dictionary<string, UInt16>(StringComparer.OrdinalIgnoreCase)
        {
            { "Computer", 3 }, { "Safe", 1416 }, { "Mainframe", 357 }, { "Box", 548 }
        };

        /// <summary>Titles for an object's loot window.</summary>
        public static UInt32 TitleFor(string kind)
        {
            switch ((kind ?? "").ToLowerInvariant())
            {
                case "safe":
                    return 0x0100032A; // ID_SAFE
                case "mainframe":
                    return 0x76000285; // ID_MAINFRAME_INFO
                default:
                    return 0x01000071; // ID_CONTAINER
            }
        }

        /// <summary>
        /// The first phase's site, picked when the player looks at a generated mission so the info window can show its
        /// distance; Stage uses it if they accept. Null for missions placed by their data.
        /// </summary>
        public static MissionSite Preview(WorldClient client, Mission mission)
        {
            ClientData data = client.playerData;
            if (mission.phases.Count == 0 || mission.phases[0].site == null)
            {
                return null;
            }

            if (data.missionPreview != null && data.missionPreviewFor == mission)
            {
                return data.missionPreview;
            }

            // Usually chosen already, off the packet thread (MissionPreviews); else here, as before
            if (!MissionPreviews.TryTake(data, mission, out MissionSite site))
            {
                double px = 0, py = 0, pz = 0;
                NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref px, ref py, ref pz);
                site = ChoosePreview(mission, px, pz, data.getCharID());
            }
            data.missionPreview = site;
            data.missionPreviewFor = mission;
            MissionOpenFloorSiteChoices.Speculate(client, mission, data.missionPreview);
            return data.missionPreview;
        }

        /// <summary>A generated mission's preview site for a player standing at (px, pz). Reads only shared read-only data.</summary>
        internal static MissionSite ChoosePreview(Mission mission, double px, double pz, uint character)
        {
            MissionPhase phase = mission.phases[0];
            int npcs = mission.npcs.Count(n => n.at == 1) + SpotsForWaves(phase);
            int objects = PlacesNeeded(phase);
            int furniture = FurnitureNeeded(phase);
            Random rng = LayoutRandom(mission.id,0,unchecked((int)character * 7919 + mission.id * 31 + Environment.TickCount));
            List<MissionSite> sites = MissionSites.For(mission.district);
            List<string> hoods = phase.neighbourhoods.Count > 0 ? phase.neighbourhoods : mission.neighbourhoods;
            Func<MissionSite,bool> certified=MissionNpcCoverage.Filter(mission,0);
            var street=MissionStreetCoverage.Filter(mission,0);
            bool Eligible(MissionSite s)=>(street==null||street(s))&&MissionInteriorSites.Eligible(phase,s,out _,npcs)&&(certified==null||certified(s));
            return MissionSites.Choose(sites, phase.site, px, pz, npcs, objects, rng, neighbourhoods: hoods, requiredFurniture: furniture,admissible:Eligible) ??
                   MissionSites.Choose(sites, "Any", px, pz, npcs, objects, rng, neighbourhoods: hoods, requiredFurniture: furniture,admissible:Eligible);
        }

        /// <summary>
        /// How many furniture pieces or object spawners a phase's site needs: one per object. A furniture kind takes furniture, a
        /// spawned kind (Safe, Computer) a spawner or else furniture. Counting only the furniture kinds let a floor with neither be
        /// picked, and its safe was never placed ("Nowhere to put object"), so the mission couldn't finish.
        /// </summary>
        public static int PlacesNeeded(MissionPhase phase) => phase.objects.Count;

        // EXACT PlaceObjects classifier: these kinds have no spawnable replacement and require actual furniture.
        public static int FurnitureNeeded(MissionPhase phase) => phase.objects.Count(d=>!ObjectGoids.ContainsKey(d.kind));

        public static int? QaSiteSeed(string dev,string database,string raw,int mission,int phase)
        {
            if(raw=="catalog")raw=mission.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if(dev!="1" || database==null || !database.StartsWith("mxotest_",StringComparison.Ordinal) || database.Length<=8 ||
                !database.All(c=>char.IsAsciiLetterOrDigit(c)||c=='_') || !int.TryParse(raw,out int seed) || seed<0) return null;
            return unchecked(seed ^ mission*31 ^ phase*104729);
        }
        internal static Random LayoutRandom(int mission,int phase,int legacySeed) => new Random(
            QaSiteSeed(Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS"),Store.config?.dbParams?.DatabaseName,
                Environment.GetEnvironmentVariable("MXO_MISSION_SITE_QA_SEED"),mission,phase) ?? legacySeed);


        /// <summary>How many of the site's NPC spots a phase's hostiles take: those that don't appear beside the player or an object.</summary>
        public static int SpotsForWaves(MissionPhase phase) => phase.Waves().Where(w => w.arrival.at == null).Sum(w => w.count);

        /// <summary>Picks and fills the site of the phase that has just started. False when the phase isn't generated.</summary>
        public static bool Stage(WorldClient client, MissionProgress progress) => StageCore(client,progress,null);
        internal static bool StagePrepared(WorldClient client,MissionProgress progress,MissionOpenFloorAdmission.Plan plan) => StageCore(client,progress,plan);
        internal static bool StageStreetPrepared(WorldClient client,MissionProgress progress,MissionStreetAdmission.Plan plan)=>StageCore(client,progress,null,null,plan);
        internal static bool StageNpcPrepared(WorldClient client,MissionProgress progress,MissionNpcInteriorAdmission.Plan plan) => StageCore(client,progress,null,plan);
        internal sealed class SiteSelection
        {
            internal readonly MissionSite Site;internal readonly Random Random;
            internal SiteSelection(MissionSite site,Random random){Site=site;Random=random;}
        }
        // The original chooser, factored once. Preview clearing belongs to successful Stage, not failed admission.
        internal static SiteSelection ChooseSite(WorldClient client,MissionProgress progress,int phaseIndex,ISet<MissionSite> rejected=null)
        {
            double px=0,py=0,pz=0;NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(),ref px,ref py,ref pz);
            return ChooseSiteAt(client,progress,phaseIndex,px,pz,rejected);
        }
        private static SiteSelection ChooseSiteAt(WorldClient client,MissionProgress progress,int phaseIndex,double px,double pz,ISet<MissionSite> rejected=null)
        {
            var mission=progress.mission;var phase=mission.phases[phaseIndex];int at=phaseIndex+1;
            var rng=LayoutRandom(mission.id,phaseIndex,unchecked((int)client.playerData.getCharID()*7919+mission.id*31+at+(int)progress.startedAt));
            List<MissionSite> sites=MissionSites.For(mission.district);
            var site=phaseIndex==0&&client.playerData.missionPreviewFor==mission?client.playerData.missionPreview:null;
            List<string> hoods=phase.neighbourhoods.Count>0?phase.neighbourhoods:mission.neighbourhoods;
            int npcs=mission.npcs.Count(n=>n.at==at)+SpotsForWaves(phase),objects=PlacesNeeded(phase),furniture=FurnitureNeeded(phase);
            Func<MissionSite,bool> certified=MissionNpcCoverage.Filter(progress.mission,phaseIndex);
            var street=progress.streetPolicy?MissionStreetCoverage.Filter(mission,phaseIndex):null;
            bool Eligible(MissionSite s)=>(rejected==null||!rejected.Contains(s))&&(street==null||street(s))&&
                MissionInteriorSites.Eligible(phase,s,out _,npcs)&&(certified==null||certified(s));
            if(site!=null&&!Eligible(site))site=null;
            site=site??MissionSites.Choose(sites,phase.site,px,pz,npcs,objects,rng,progress.sites,hoods,requiredFurniture:furniture,admissible:Eligible)
                ??MissionSites.Choose(sites,"Any",px,pz,npcs,objects,rng,progress.sites,hoods,requiredFurniture:furniture,admissible:Eligible);
            return new SiteSelection(site,rng);
        }
        private static bool StageCore(WorldClient client,MissionProgress progress,MissionOpenFloorAdmission.Plan prepared,MissionNpcInteriorAdmission.Plan npcPrepared=null,MissionStreetAdmission.Plan streetPrepared=null)
        {
            MissionPhase phase = progress.Phase;
            Mission mission = progress.mission;
            if (phase?.site == null)
            {
                return false;
            }

            double px=0,py=0,pz=0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(),ref px,ref py,ref pz);
            int at = progress.phaseIndex + 1;
            List<MissionNpc> placed = mission.npcs.Where(n => n.at == at).ToList();
            int objects = PlacesNeeded(phase);
            int furniture = FurnitureNeeded(phase);
            Random rng=null;MissionSite site;
            if(prepared==null)
            {
                if(npcPrepared!=null)npcPrepared.RequireStaging(client);if(streetPrepared!=null)streetPrepared.RequireStaging(client);
                var selected=streetPrepared?.Selected??npcPrepared?.Selected??ChooseSiteAt(client,progress,progress.phaseIndex,px,pz);rng=selected.Random;site=selected.Site;
                client.playerData.missionPreview = null;
                client.playerData.missionPreviewFor = null;
                client.playerData.missionPreviewChoice = null;
                if (site == null)
                {
                    Output.WriteLine("[MISSION] No site for phase " + at + " of '" + mission.title + "'");
                    return false;
                }
            }
            else
            {
                prepared.RequireCurrent(client,progress);
                site=prepared.Site;
                if(prepared.Adopted)progress.openFloorResolvedPhase=progress.phaseIndex;
                client.playerData.missionPreview=null;client.playerData.missionPreviewFor=null;client.playerData.missionPreviewChoice=null;
            }

            // No layout RNG is consumed between site choice and object placement. Materialize the
            // same choices here so an unsupported bound record fails before any NPC/global mob exists.
            // NPC-only replay owns no object choices/RNG; fresh paths retain249 source-pool preparation.
            var objectChoices=streetPrepared!=null?streetPrepared.Choices():prepared==null?StageSourceChoices(phase,site,rng,npcPrepared,placed.Count+SpotsForWaves(phase)):null;
            if(streetPrepared!=null)foreach(var c in objectChoices){var state=new MissionObjectState{spot=c.Spot,goid=c.Goid};MissionBoundObjectPoses.RequireCurrent(state);}
            if(prepared!=null)
                foreach(var c in prepared.Selection.Choices)
                {
                    var state=new MissionObjectState {spot=c.ReadSpot(),goid=c.Goid,OpenFloor=prepared.Poses.TryGetValue(c.ObjectId,out var fixedPose)?fixedPose:null};
                    MissionBoundObjectPoses.RequireCurrent(state);
                }

            var streetSelection=MissionStreetCoverage.Stage(progress,site,streetPrepared!=null?System.Text.Json.JsonSerializer.SerializeToElement(streetPrepared.Pending.Selection,MissionProgress.SaveJson):prepared!=null?prepared.Selection.Street:npcPrepared?.Pending?.Street??default);
            progress.site = site;
            if(npcPrepared?.Adopted==true)
            {
                progress.npcInteriorWitnesses[progress.phaseIndex]=npcPrepared.Pending.Witness;progress.npcInteriorResolvedPhase=progress.phaseIndex;
            }
            if(prepared?.Selection.Elevator!=null)progress.elevatorWitnesses[MissionOpenFloorSite.CatalogFingerprint(site)]=prepared.Selection.Elevator;
            var elevatorWitness=progress.ElevatorFor(site);var floorDoor=MissionElevatorPoses.Floor(site,elevatorWitness);
            var lobbyDoor=elevatorWitness==null?new MissionOpenFloorResolver.Position(site.lobbyDoor.pos_x,site.lobbyDoor.pos_y,site.lobbyDoor.pos_z):MissionElevatorPoses.Position(elevatorWitness.Lobby);
            var npcWitness=MissionNpcInteriorAdmission.Current(progress);
            if(npcWitness!=null){floorDoor=MissionElevatorPoses.Position(npcWitness.Floor.Position);lobbyDoor=MissionElevatorPoses.Position(npcWitness.Lobby.Position);}
            if(streetSelection!=null){floorDoor=MissionElevatorPoses.Position(streetSelection.Context.Floor.Position);lobbyDoor=MissionElevatorPoses.Position(streetSelection.Context.Lobby.Position);}
            progress.sites.Add(site);
            progress.waypoints = new List<MissionWaypoint>
            {
                new MissionWaypoint
                {
                    x = floorDoor.X, y = floorDoor.Y, z = floorDoor.Z,
                    doorHex = MissionSites.DoorHex(site.elevatorDoor)
                }
            };
            progress.exits.Clear();
            progress.exits.Add(new[] { lobbyDoor.X,lobbyDoor.Y,lobbyDoor.Z });
            Output.WriteDebugLog("[MISSION] Phase " + at + " at a " + site.style + " floor in " + site.neighbourhood + " (" + site.CentreX + "," + site.floorY + "," +
                                 site.CentreZ + "), elevator " + MissionSites.DoorHex(site.elevatorDoor) + " at " + floorDoor.X + "," + floorDoor.Y + "," + floorDoor.Z + ", " + site.npcSpots.Count + " NPC spots; lobby car " + MissionSites.DoorHex(site.lobbyDoor) + " at " + lobbyDoor.X + "," + lobbyDoor.Y + "," + lobbyDoor.Z);

            // NPC spots: the mission's own NPCs deepest in, away from the elevator; the hostiles between
            IEnumerable<double[]> sourceSpots=site.npcSpots;
            if(MissionOpenFloorAdmission.Requires(phase)&&placed.Count+SpotsForWaves(phase)>0)
            {
                int count=placed.Count+SpotsForWaves(phase);
                if(!MissionInteriorSites.TryAllocate(site,count,out var allocated,out string why,elevatorWitness))throw new MissionCheckpointException("Interior NPC admission changed: "+why);
                if(allocated.Length>0)sourceSpots=allocated;
            }
            List<double[]> spots = sourceSpots
                .OrderByDescending(s => Distance2(s[0], s[2], site.elevatorDoor.pos_x, site.elevatorDoor.pos_z))
                .ToList();
            int next = 0;
            double[] NextSpot()
            {
                if(npcWitness!=null)
                {
                    if(next>=npcWitness.Selection.Actors.Length)throw new MissionCheckpointException("NPC certified prefix exhausted");
                    return npcWitness.Selection.Actors[next++].Standing;
                }
                double[] spot = spots[next % spots.Count];
                int lap = next / spots.Count;
                next++;
                // Out of spots: stand beside one already taken
                return lap == 0 ? spot : new[] { spot[0] + 120 * lap, spot[1], spot[2] + 80 * lap, spot[3] };
            }

            ushort level = PlayerLevel(client);
            List<MissionNpc> besideObjects = new List<MissionNpc>();
            foreach (MissionNpc npc in placed)
            {
                if(npcWitness!=null&&MissionNpcInteriorPlanning.UsesPlayerAtArrival(npc.arrival))continue;
                double[] spot = NextSpot();
                if (npc.arrival.Late)
                {
                    // Arrives later: its spot is kept for it
                    progress.reservedSpots[npc.id] = spot;
                    continue;
                }

                if (npc.arrival.AtObject != 0)
                {
                    besideObjects.Add(npc); // once the objects are placed
                    continue;
                }

                Mob mob = MissionRuntime.SpawnNpc(client, mission, npc, spot[0], spot[1], spot[2],
                    level: npc.level > 1 ? npc.level : level, friendly: progress.IsFriendly(npc),placement:MissionNpcInteriorAdmission.ActorPoint(progress,"Npc",npc.id,0,spot));
                if (mob == null)
                {
                    progress.pendingNpcPlacements.Add(npc.id);
                    progress.reservedSpots[npc.id] = spot;
                    progress.justArrived.Add(npc);
                }
                MissionRuntime.AddMob(client, mob);
            }

            // Hostiles on the site's spots: the phase's own, then its waves; those that come later have their spots kept
            List<MissionWave> placeLater = new List<MissionWave>();
            foreach (MissionWave wave in phase.Waves())
            {
                if (wave.count <= 0 || !Enemies.ContainsKey(wave.enemy ?? ""))
                {
                    continue;
                }

                if (wave.arrival.at != null)
                {
                    if (!wave.arrival.Late)
                    {
                        placeLater.Add(wave); // beside the player or an object, from the start
                    }

                    continue;
                }

                List<double[]> enemySpots = new List<double[]>();
                for (int i = 0; i < wave.count; i++)
                {
                    enemySpots.Add(NextSpot());
                }

                if (wave.arrival.Late)
                {
                    progress.SpotsFor(wave.id).AddRange(enemySpots);
                }
                else
                {
                    if (!SpawnWave(client, progress, wave, enemySpots))
                    {
                        progress.SpotsFor(wave.id).AddRange(enemySpots);
                        progress.wavesJustArrived.Add(wave);
                    }
                }
            }

            if(prepared==null)PlaceObjects(client, progress, objectChoices);
            else PlacePreparedObjects(client,progress,prepared);

            for (int i = 0; i < besideObjects.Count; i++)
            {
                double[] spot = MissionRuntime.ArrivalSpot(client, progress, besideObjects[i].arrival, i, px, py, pz);
                Mob mob = MissionRuntime.SpawnNpc(client, mission, besideObjects[i], spot[0], spot[1], spot[2],
                    level: besideObjects[i].level > 1 ? besideObjects[i].level : level, friendly: progress.IsFriendly(besideObjects[i]));
                if (mob == null)
                {
                    progress.pendingNpcPlacements.Add(besideObjects[i].id);
                    progress.justArrived.Add(besideObjects[i]);
                }
                MissionRuntime.AddMob(client, mob);
            }

            foreach (MissionWave wave in placeLater)
            {
                List<double[]> beside = new List<double[]>();
                for (int i = 0; i < wave.count; i++)
                {
                    beside.Add(MissionRuntime.ArrivalSpot(client, progress, wave.arrival, besideObjects.Count + i, px, py, pz));
                }

                if (!SpawnWave(client, progress, wave, beside)) progress.wavesJustArrived.Add(wave);
            }

            return true;
        }

        /// <summary>
        /// A wave of the phase's generated hostiles, at these spots: when the phase starts, or when the wave arrives. The
        /// phase's own (enemies=) are wave 0.
        /// </summary>
        public static bool SpawnWave(WorldClient client, MissionProgress progress, MissionWave wave, List<double[]> spots, bool alarmArrival = false)
        {
            MissionPhase phase = progress.Phase;
            if (phase == null || string.IsNullOrEmpty(wave.enemy) || !Enemies.TryGetValue(wave.enemy, out var template))
            {
                return true;
            }

            // Plan the entire wave first, so a failed placement can retry without duplicating half a wave.
            List<NavPoint> floor = new List<NavPoint>();
            foreach (double[] spot in spots)
            {
                var certified=MissionNpcInteriorAdmission.ActorPoint(progress,"Wave",wave.id,floor.Count,spot);
                NavPoint placed=certified??default;
                if (!certified.HasValue&&!MissionPlacement.ForSpawn(client, spot[0], spot[1], spot[2], wave.arrival.AtPlayer, out placed, reserved: floor))
                {
                    progress.pendingWavePlacements.Add(wave.id);
                    return false;
                }
                floor.Add(placed);
            }
            int at = progress.phaseIndex + 1;
            ushort level = PlayerLevel(client);
            for (int i = 0; i < spots.Count; i++)
            {
                // Numbered on through the phase's waves, so no two of its hostiles share an id
                int n = progress.hostiles.Count;
                double[] spot = spots[i];
                MissionNpc enemy = new MissionNpc
                {
                    id = (ushort)(1000 + at * 50 + n),
                    handle = template.handle,
                    friendly = false,
                    attacksOnSight = true,
                    rsiHex = template.rsi[n % template.rsi.Length],
                    level = level,
                    maxHealth = (ushort)(150 + 40 * level),
                    weapon = template.weapon,
                    arrival = wave.arrival
                };
                Mob mob = MissionRuntime.SpawnNpc(client, progress.mission, enemy, spot[0], spot[1], spot[2], placement: floor[i]);
                if (alarmArrival && !mob.isFriendly && mob.aggroKind != MobAggroKind.Passive)
                {
                    mob.missionAlarmArrival = true;
                }
                MissionRuntime.AddMob(client, mob);
                progress.hostiles.Add(mob);
                progress.hostileWave[mob] = wave.id;
            }
            progress.pendingWavePlacements.Remove(wave.id);
            return true;
        }

        internal sealed class ObjectChoice
        {
            internal readonly MissionObjectDef Definition;
            internal readonly StaticWorldObject Spot;
            internal readonly ushort Goid;
            internal ObjectChoice(MissionObjectDef definition,StaticWorldObject spot,ushort goid)
            {Definition=definition;Spot=spot;Goid=goid;}
        }
        internal sealed class SourcePools
        {
            internal readonly MissionElevatorWitness Elevator;
            private readonly HashSet<StaticWorldObject> allowed;
            internal readonly GeneratedSafeAssignment SafeAssignment;
            internal SourcePools(MissionElevatorWitness elevator,IEnumerable<StaticWorldObject> rows,GeneratedSafeAssignment safeAssignment=null)
            {Elevator=elevator;allowed=new HashSet<StaticWorldObject>(rows);SafeAssignment=safeAssignment;}
            internal bool Allows(StaticWorldObject row)=>allowed.Contains(row);
            internal bool AllowsFirst(MissionObjectDef def,StaticWorldObject row)=>Allows(row)&&(SafeAssignment==null||SafeAssignment.CanChooseFirst(def,row));
        }
        // Fresh-only row assignment. Native bindings and default legacy selectors remain unchanged.
        internal sealed class GeneratedSafeAssignment
        {
            internal readonly Dictionary<MissionObjectDef,StaticWorldObject> Native;
            private readonly MissionObjectDef[] remaining;
            private readonly StaticWorldObject[] rows;
            private readonly HashSet<StaticWorldObject> furniture;
            private readonly Func<MissionObjectDef,StaticWorldObject,bool> sourceEdge;
            internal GeneratedSafeAssignment(Dictionary<MissionObjectDef,StaticWorldObject> native,IEnumerable<MissionObjectDef> definitions,
                IEnumerable<StaticWorldObject> sources,IEnumerable<StaticWorldObject> containers,Func<MissionObjectDef,StaticWorldObject,bool> sourceEdge=null)
            {Native=native;remaining=definitions.ToArray();rows=sources.ToArray();furniture=new HashSet<StaticWorldObject>(containers);this.sourceEdge=sourceEdge;}
            private bool Edge(MissionObjectDef def,StaticWorldObject row)=>
                (string.Equals(def.kind,"Safe",StringComparison.OrdinalIgnoreCase)?MissionSites.Goid(row)==1410:
                ObjectGoids.ContainsKey(def.kind)||furniture.Contains(row))&&(sourceEdge==null||sourceEdge(def,row));
            internal bool Complete(int start=0,StaticWorldObject excluded=null,ISet<StaticWorldObject> used=null)
            {
                var assigned=new Dictionary<StaticWorldObject,int>();
                bool Match(int index,HashSet<StaticWorldObject> seen)
                {
                    foreach(var row in rows)
                    {
                        if(ReferenceEquals(row,excluded)||(used?.Contains(row)??false)||!Edge(remaining[index],row)||!seen.Add(row))continue;
                        if(!assigned.TryGetValue(row,out int previous)||Match(previous,seen)){assigned[row]=index;return true;}
                    }
                    return false;
                }
                for(int i=start;i<remaining.Length;i++)if(!Match(i,new HashSet<StaticWorldObject>()))return false;
                return true;
            }
            internal bool CanChooseFirst(MissionObjectDef def,StaticWorldObject row)=>
                remaining.Length>0&&ReferenceEquals(remaining[0],def)&&Edge(def,row)&&Complete(1,row);
            internal IEnumerable<ObjectChoice> Select(MissionPhase phase,MissionSite site,Random rng)
            {
                // Exactly the legacy draw count/order, including rows excluded from this assignment.
                var containers=site.containers.Select(row=>new{row,key=rng.Next()}).OrderBy(x=>x.key).Select(x=>x.row).ToList();
                var spawners=site.objectSpots.Select(row=>new{row,key=rng.Next()}).OrderBy(x=>x.key).Select(x=>x.row).ToList();
                var used=new HashSet<StaticWorldObject>();int index=0;
                foreach(var def in phase.objects)
                {
                    if(Native.TryGetValue(def,out var native)){yield return new ObjectChoice(def,native,MissionSites.Goid(native));continue;}
                    IEnumerable<StaticWorldObject> priority;
                    if(ObjectGoids.ContainsKey(def.kind))
                        priority=spawners.Where(r=>MissionSites.ObjectSpawners.TryGetValue(MissionSites.Goid(r),out var kind)&&string.Equals(kind,def.kind,StringComparison.OrdinalIgnoreCase))
                            .Concat(spawners).Concat(containers);
                    else
                    {
                        bool phone=string.Equals(def.kind,"Phone",StringComparison.OrdinalIgnoreCase);
                        priority=containers.Where(r=>(MissionSites.Goid(r)==MissionSites.PhoneGoId)==phone).Concat(containers);
                    }
                    var spot=priority.FirstOrDefault(row=>rows.Contains(row)&&!used.Contains(row)&&Edge(def,row)&&Complete(index+1,row,used));
                    if(spot==null)throw new MissionCheckpointException("Generated Safe assignment lost complete source capacity");
                    used.Add(spot);index++;
                    yield return new ObjectChoice(def,spot,ExpectedConcrete(def,spot));
                }
            }
        }
        // Necessary preselection only. No RNG, site mutation, fixed-choice repair or body planning.
        internal static bool TrySourcePools(MissionPhase phase,MissionSite site,int npcCount,out SourcePools pools,out string refusal)
        {
            pools=null;refusal=null;
            if(MissionBoundFurnitureAdmission.Applies(phase,site))return MissionBoundFurnitureAdmission.TryPools(phase,site,out pools,out refusal);
            if(phase==null||site==null)return true;
            bool phoneGoal=phase.objects.Any(def=>string.Equals(def.kind,"Phone",StringComparison.OrdinalIgnoreCase));
            var rejectedPhones=new HashSet<StaticWorldObject>(FurnitureNeeded(phase)==0?Array.Empty<StaticWorldObject>():
                site.containers.Where(r=>MissionSites.Goid(r)==MissionSites.PhoneGoId&&!MissionObjectPoses.BoundSourceCanReach(site,r,phoneGoal)));
            if(!MissionOpenFloorAdmission.Requires(phase))
            {
                if(rejectedPhones.Count==0)return true;
                var available=site.containers.Where(r=>!rejectedPhones.Contains(r)).ToArray();
                if(available.Length<FurnitureNeeded(phase)){refusal="NoInteriorNativeUse:Phone";return false;}
                pools=new SourcePools(null,site.objectSpots.Concat(available));
                return true;
            }
            if(!TryLegacyBoundRoom(phase,site,out int? boundRoom,out refusal))return false;
            var taken=new HashSet<StaticWorldObject>();var remaining=new List<MissionObjectDef>();
            var nativeAssignments=new Dictionary<MissionObjectDef,StaticWorldObject>();
            foreach(var def in phase.objects)
            {
                var candidates=site.realObjects.Where(o=>!taken.Contains(o)&&
                    string.Equals(MissionSites.RealObjects[MissionSites.Goid(o)],def.kind,StringComparison.OrdinalIgnoreCase));
                var real=candidates.FirstOrDefault(o=>BoundSourceInRoom(o,boundRoom));
                if(real==null&&candidates.Any()){refusal="BoundPropOutsideArrivalRoom";return false;}
                if(real!=null)
                {
                    if(!MissionObjectPoses.BoundSourceCanReach(site,real)){refusal="NoInteriorNativeUse:"+def.kind;return false;}
                    taken.Add(real);nativeAssignments.Add(def,real);
                }
                else remaining.Add(def);
            }
            var rows=site.objectSpots.Concat(site.containers).Where(r=>!rejectedPhones.Contains(r)&&BoundSourceInRoom(r,boundRoom)).ToArray();
            bool freeSafe=remaining.Any(d=>string.Equals(d.kind,"Safe",StringComparison.OrdinalIgnoreCase));
            GeneratedSafeAssignment safeAssignment=null;
            if(freeSafe)
            {
                if(rows.Concat(taken).Select(MissionOpenFloorSite.SpotFingerprint).Distinct().Count()!=rows.Length+taken.Count)
                {refusal="AmbiguousGeneratedSafeSourcePool";return false;}
                safeAssignment=new GeneratedSafeAssignment(nativeAssignments,remaining,rows,site.containers);
                if(!safeAssignment.Complete()){refusal="InsufficientCompatibleGeneratedSafeSources";return false;}
            }
            if(boundRoom.HasValue||rejectedPhones.Count>0)
            {
                int availableSpawners=rows.Count(site.objectSpots.Contains),availableFurniture=rows.Count(site.containers.Contains);
                int spawnedNeeded=remaining.Count(d=>ObjectGoids.ContainsKey(d.kind)),boundNeeded=remaining.Count-spawnedNeeded;
                if(availableFurniture<boundNeeded+Math.Max(0,spawnedNeeded-availableSpawners))
                {refusal="InsufficientArrivalRoomSources";return false;}
            }
            bool mayAdopt=remaining.Any(d=>ObjectGoids.ContainsKey(d.kind)&&rows.Any(raw=>MissionOpenFloorAdmission.Target(ExpectedConcrete(d,raw),raw)));
            if(!mayAdopt){if(safeAssignment!=null||boundRoom.HasValue||rejectedPhones.Count>0)pools=new SourcePools(null,rows,safeAssignment);return true;} // No fresh Safe can escape unsupported as legacy.
            if(!MissionElevatorPoses.TrySelectionContext(site,out var context,out refusal))return false;
            if(context==null){if(safeAssignment!=null||boundRoom.HasValue||rejectedPhones.Count>0)pools=new SourcePools(null,rows,safeAssignment);return true;} // Existing legacy geometry contract.
            foreach(var raw in taken)
                if(!MissionElevatorPoses.CompatibleSource(site,raw,context,out refusal))return false;
            var allowed=rows.Where(raw=>MissionElevatorPoses.CompatibleSource(site,raw,context,out _)).ToArray();
            if(rows.Concat(taken).Select(MissionOpenFloorSite.SpotFingerprint).Distinct().Count()!=rows.Length+taken.Count)
            {refusal="AmbiguousElevatorSourcePool";return false;}
            int spawners=site.objectSpots.Count(allowed.Contains),furniture=site.containers.Count(allowed.Contains);
            int spawned=remaining.Count(d=>ObjectGoids.ContainsKey(d.kind)),native=remaining.Count-spawned;
            if(furniture<native+Math.Max(0,spawned-spawners))
            {refusal="InsufficientCompatibleElevatorSources";return false;}
            if(safeAssignment!=null)
            {
                safeAssignment=new GeneratedSafeAssignment(nativeAssignments,remaining,allowed,site.containers);
                if(!safeAssignment.Complete()){refusal="InsufficientCompatibleGeneratedSafeSources";return false;}
            }
            if(!MissionInteriorSites.TryAllocate(site,npcCount,out _,out refusal,context))return false;
            pools=new SourcePools(context,allowed,safeAssignment);return true;
        }
        private static bool TryLegacyBoundRoom(MissionPhase phase,MissionSite site,out int? room,out string refusal)
        {
            room=null;refusal=null;
            if(site?.metrId!=1||!MissionOpenFloorAdmission.Requires(phase)||MissionBoundFurnitureAdmission.Applies(phase,site)||
                !site.realObjects.Concat(site.containers).Any(o=>MissionSites.Goid(o)==326||MissionBoundFurniturePoses.SupportsGoid(MissionSites.Goid(o))))return true;
            if(!MissionStreetCoverage.TryFurnitureContext(site,out var street,out refusal))return false;
            if(street!=null)room=street.Floor.Node.Region;
            return true;
        }
        internal static bool BoundSourceInRoom(StaticWorldObject raw,int? room)
        {
            if(!room.HasValue)return true;ushort goid=MissionSites.Goid(raw);var state=new MissionObjectState{spot=raw,goid=goid};
            if(goid==326)return MissionBoundObjectPoses.TryCurrentRegion(state,out _,out int region,out _)&&region==room.Value;
            return !MissionBoundFurniturePoses.SupportsGoid(goid)||MissionBoundFurniturePoses.TryBounds(state,out var bounds,out _)&&bounds.Region==room.Value;
        }
        // Shared exact chooser. Staging materializes it before publishing any phase entities.
        internal static IEnumerable<ObjectChoice> SelectObjects(MissionPhase phase,MissionSite site,Random rng)
            =>SelectObjectsFromPools(phase,site,rng,null);
        internal static ObjectChoice[] PrepareSourcePoolChoices(MissionPhase phase,MissionSite site,Random rng,int npcCount)
        {
            if(!TrySourcePools(phase,site,npcCount,out var pools,out string refusal))
                throw new MissionCheckpointException("Object source selection refused: "+refusal);
            var choices=SelectObjectsFromPools(phase,site,rng,pools).ToArray();
            foreach(var choice in choices)
                if(choice.Spot!=null){var state=new MissionObjectState{spot=choice.Spot,goid=choice.Goid};MissionBoundObjectPoses.RequireCurrent(state);}
            return choices;
        }
        internal static IEnumerable<ObjectChoice> SelectObjectsFromPools(MissionPhase phase,MissionSite site,Random rng,SourcePools pools)
        {
            if(pools?.SafeAssignment!=null)
            {
                foreach(var choice in pools.SafeAssignment.Select(phase,site,rng))yield return choice;
                yield break;
            }
            if(!TryLegacyBoundRoom(phase,site,out int? boundRoom,out string refusal))throw new MissionCheckpointException(refusal);
            // Preserve one existing key/draw per ORIGINAL row, even for prefiltered sources.
            List<StaticWorldObject> furniture = site.containers.Select(s=>new{Spot=s,Key=rng.Next()})
                .Where(s=>BoundSourceInRoom(s.Spot,boundRoom)&&(pools==null||pools.Allows(s.Spot))).OrderBy(s=>s.Key).Select(s=>s.Spot).ToList();
            List<StaticWorldObject> spawners = site.objectSpots.Select(s=>new{Spot=s,Key=rng.Next()})
                .Where(s=>pools==null||pools.Allows(s.Spot)).OrderBy(s=>s.Key).Select(s=>s.Spot).ToList();
            HashSet<StaticWorldObject> taken = new HashSet<StaticWorldObject>();
            foreach (MissionObjectDef def in phase.objects)
            {
                StaticWorldObject spot;
                UInt16 goid;
                StaticWorldObject real = site.realObjects.FirstOrDefault(o => !taken.Contains(o) && BoundSourceInRoom(o,boundRoom) &&
                    string.Equals(MissionSites.RealObjects[MissionSites.Goid(o)], def.kind, StringComparison.OrdinalIgnoreCase));
                if (real != null)
                {
                    // One already standing there, bound in place as retail bound its filing cabinets
                    spot = real;
                    goid = MissionSites.Goid(real);
                    taken.Add(real);
                }
                else if (ObjectGoids.TryGetValue(def.kind, out goid))
                {
                    // Spawned at a spawner meant for it, or any spawner, or failing that in place of some furniture
                    spot = spawners.FirstOrDefault(s => string.Equals(MissionSites.ObjectSpawners[MissionSites.Goid(s)], def.kind,
                               StringComparison.OrdinalIgnoreCase)) ?? spawners.FirstOrDefault() ?? furniture.FirstOrDefault();
                    if (spot != null && spot != furniture.FirstOrDefault())
                    {
                        spawners.Remove(spot);
                    }
                    else
                    {
                        furniture.Remove(spot);
                    }
                }
                else
                {
                    bool phone = string.Equals(def.kind, "Phone", StringComparison.OrdinalIgnoreCase);
                    spot = furniture.FirstOrDefault(f => (MissionSites.Goid(f) == MissionSites.PhoneGoId) == phone) ?? furniture.FirstOrDefault();
                    furniture.Remove(spot);
                    goid = spot == null ? (UInt16)0 : MissionSites.Goid(spot);
                }

                yield return new ObjectChoice(def,spot,GeneratedConcrete(spot,goid));
            }
        }

        internal static ObjectChoice[] PrepareObjectChoices(MissionPhase phase,MissionSite site,Random rng)
        {
            var choices=SelectObjects(phase,site,rng).ToArray();
            foreach(var choice in choices)
                if(choice.Spot!=null){var state=new MissionObjectState{spot=choice.Spot,goid=choice.Goid};MissionBoundObjectPoses.RequireCurrent(state);}
            return choices;
        }
        internal static ObjectChoice[] StageSourceChoices(MissionPhase phase,MissionSite site,Random rng,
            MissionNpcInteriorAdmission.Plan npcPrepared,int reserved) => npcPrepared?.ObjectReplay==true
                ?StageObjectChoices(phase,site,rng,npcPrepared):PrepareSourcePoolChoices(phase,site,rng,reserved);

        internal static ObjectChoice[] StageObjectChoices(MissionPhase phase,MissionSite site,Random rng,MissionNpcInteriorAdmission.Plan npcPrepared)
        {
            if(npcPrepared?.ObjectReplay==true)
            {
                if(phase.objects.Count!=0||!ReferenceEquals(npcPrepared.Progress.Phase,phase)||!ReferenceEquals(npcPrepared.Selected.Site,site))
                    throw new MissionCheckpointException("Changed NPC-only replay object definitions/site");
                return Array.Empty<ObjectChoice>(); // The durable NPC-only selection owns NO object choices/RNG.
            }
            return PrepareObjectChoices(phase,site,rng); // Fresh and non-adopted paths retain all original draws.
        }
        private static void PlaceObjects(WorldClient client, MissionProgress progress, IReadOnlyList<ObjectChoice> choices)
        {
            foreach (ObjectChoice choice in choices)
            {
                MissionObjectDef def=choice.Definition;StaticWorldObject spot=choice.Spot;ushort goid=choice.Goid;
                if (spot == null)
                {
                    Output.WriteLine("[MISSION] Nowhere to put object " + def.id + " (" + def.kind + ")");
                    continue;
                }

                MissionObjectState state = new MissionObjectState
                {
                    def = def,
                    spot = spot,
                    goid = goid,
                    entity = EntityBase + (UInt64)client.playerData.missionInstanceCounter * 1000UL + (UInt64)(progress.phaseIndex * 50 + def.id)
                };
                progress.objects[def.id] = state;
                MissionStreetFurnitureRoutes.BindValidatedCurrent(progress,state);
                SpawnObject(client, progress, state);
                var pose = MissionObjectPoses.ForPresentation(state);
                Output.WriteDebugLog("[MISSION] Object " + def.id + " (" + def.kind + ") is a " + state.PresentationGoid + " at " + pose.X + "," +
                                     pose.Y + "," + pose.Z);
            }
        }

        /// <summary>
        /// Retail spawned a mission's containers as dynamic objects bound to the static they stand in for, with the mission's
        /// key (The Internuncio's filing cabinet; the tutorial's wardrobe), and the client can only use them then.
        /// </summary>
        /// <summary>
        /// A computer's states, from its record in the client's gameobjects.gob (0x960 to 0x965, default 0x960). Tried in the
        /// client: 0x960 is idle; 0x961 offers Take (80 c7 use 5); 0x962 offers Put (use 8) with a matching mission key; 0x963 to 0x965 offer Hack (use
        /// 4). The earlier no-item probe did not satisfy the Put key rule. Containers (Wall Safe, Filing Cabinet) default to 0x835, which offers Open (use 3).
        /// </summary>
        public const UInt32 ComputerIdle = 0x960, ComputerTake = 0x961, ComputerPut = 0x962, ComputerHack = 0x963;

        /// <summary>Computer and MainFrame_Computer (AttributeClass20): the client's state machine decides what they offer.</summary>
        public static bool IsComputer(UInt16 goid)
        {
            return typeof(GameObjectDefinitions).GetField("Object" + goid)?.FieldType == typeof(AttributeClass20);
        }

        /// <summary>
        /// Objects the player can click: computers, and containers (AttributeClass46: safes, cabinets, boxes, desks, dressers;
        /// 369: the wardrobe), whose default state offers Open. The phone isn't known to be.
        /// </summary>
        public static bool IsClickable(UInt16 goid)
        {
            Type type = typeof(GameObjectDefinitions).GetField("Object" + goid)?.FieldType;
            return type == typeof(AttributeClass20) || type == typeof(AttributeClass46) || type == typeof(AttributeClass369);
        }

        /// <summary>What a computer offers for its open goal: Take for one that gives an item, Hack for the rest.</summary>
        public static UInt32 ComputerStateFor(MissionProgress progress, MissionObjectState state)
        {
            foreach (MissionObjective objective in progress.OpenObjectives())
            {
                if (objective.objectId == state.def.id)
                {
                    return objective.type == MissionGoalType.Put ? ComputerPut :
                        objective.type == MissionGoalType.Search && objective.item != 0 ? ComputerTake : ComputerHack;
                }
            }

            return ComputerIdle;
        }

        /// <summary>
        /// True when a non-computer container with an OpenedState (0x834, which disables Open/use 3 in data/object_states.csv)
        /// has at least one objective in the current phase and every objective targeting it is done.
        /// </summary>
        internal static bool ContainerFinished(MissionProgress progress, MissionObjectState state)
        {
            if (progress?.Phase == null || state?.def == null) return false;
            ushort goid = state.PresentationGoid;
            if (IsComputer(goid) || ObjectStates.OpenedState(goid) == 0) return false;
            bool hadAny = false;
            foreach (MissionObjective objective in progress.Phase.missionObjectives)
            {
                if (objective.objectId != state.def.id) continue;
                if (!progress.IsDone(objective.goal)) return false;
                hadAny = true;
            }
            return hadAny;
        }

        internal static bool MarkContainerOpened(WorldClient client, MissionObjectState state)
        {
            ushort goid = state.PresentationGoid;
            UInt32 opened = ObjectStates.OpenedState(goid);
            if (opened == 0 || state.shownState == opened) return false;
            if (!ObjectStates.ShowOpened(client, state.entity, goid)) return false;
            state.shownState = opened;
            return true;
        }

        /// <summary>
        /// After goals change: each computer offers what its next goal needs, or nothing (CurrentState, update mask 01 08);
        /// each finished container moves to OpenedState (0x834, update mask 01 20 on AttributeClass46), disabling Open (use 3).
        /// </summary>
        public static void RefreshObjects(WorldClient client, MissionProgress progress)
        {
            foreach (MissionObjectState state in progress.objects.Values)
            {
                ushort goid = state.PresentationGoid;
                if (IsComputer(goid))
                {
                    UInt32 wanted = ComputerStateFor(progress, state);
                    ClientView view = client.viewMan.FindViewForEntity(state.entity);
                    if (wanted == state.shownState || view == null)
                    {
                        continue;
                    }

                    state.shownState = wanted;
                    byte[] value = NumericalUtils.uint32ToByteArray(wanted, 1);
                    client.messageQueue.addObjectMessage(WorldServer.BuildViewUpdate(view.ViewID, new byte[] { 0x01, 0x08 }.Concat(value).ToArray()), false);
                    continue;
                }

                if (ContainerFinished(progress, state))
                {
                    MarkContainerOpened(client, state);
                }
            }
        }

        internal static void RestoreObjects(WorldClient client, MissionProgress progress)
        {
            foreach(var state in progress.objects.Values)
            {
                state.entity=EntityBase+(ulong)client.playerData.missionInstanceCounter*1000UL+(ulong)(progress.phaseIndex*50+state.def.id);
                state.lootOpen=false;state.putOpen=false;
                if(client.viewMan.FindViewForEntity(state.entity)==null)SpawnObject(client,progress,state);
            }
        }

        // A generated proxy is independent of its spawner; unrelated same-prototype furniture keeps its existing binding.
        internal static void ConfigureSourceBinding(GameObject obj,MissionObjectState state)
        {
            if(MissionSites.Goid(state.spot)==state.PresentationGoid)obj.SetRelatedStaticObjId(state.spot.mxoStaticId);
            else obj.UnsetRelatedStaticObjId();
        }

        private static void SpawnObject(WorldClient client, MissionProgress progress, MissionObjectState state)
        {
            if(MissionProxyIntroduction.Deferred(state))return;
            SpawnObjectNow(client,progress,state);
        }
        internal static void IntroduceDeferredObjects(WorldClient client,MissionProgress progress)
        {
            foreach(var state in progress.objects.Values)
                if(MissionProxyIntroduction.Ready(client,progress,state))SpawnObjectNow(client,progress,state);
        }
        private static void SpawnObjectNow(WorldClient client, MissionProgress progress, MissionObjectState state)
        {
            ushort goid = state.PresentationGoid;
            FieldInfo field = typeof(GameObjectDefinitions).GetField("Object" + goid);
            if (field == null)
            {
                return;
            }

            GameObject obj = (GameObject)Activator.CreateInstance(field.FieldType, field.Name, goid);
            // Bound to the static only when it's the same object, as retail bound its filing cabinets and dressers (08 <goid>
            // <static>). At a spawner marker retail spawned it free (0c, no static): the client's definitions give the
            // spawners no Info or Usable part, so a mission object bound to one couldn't be selected.
            ConfigureSourceBinding(obj,state);
            obj.DisableAllAttributes();
            ushort instance = client.playerData.missionInstanceCounter;
            ApplyObjectPose(obj,state);
            // Retail's mission containers (The Internuncio's filing cabinets and wall safes, 04 c6 01 <quaternion> <position> 04
            // ff 98 02 02): use count 1 and the mission's key with element 0xff
            SetAttribute(obj, "MissionKey", new byte[] { ContainerElement, (byte)instance, (byte)(instance >> 8), 2 });
            SetAttribute(obj, "UseCount", new byte[] { 1 });
            if (IsComputer(goid))
            {
                // In its default state a computer can't be selected
                state.shownState = ComputerStateFor(progress, state);
                SetAttribute(obj, "CurrentState", NumericalUtils.uint32ToByteArray(state.shownState, 1));
            }
            else if (ContainerFinished(progress, state))
            {
                // Already-completed containers respawn in OpenedState (0x834, Open disabled) across relogs.
                UInt32 opened = ObjectStates.OpenedState(goid);
                state.shownState = opened;
                SetAttribute(obj, "CurrentState", NumericalUtils.uint32ToByteArray(opened, 1));
            }
            else if (state.def.locked && UtilityAbilities.IsLockable(goid) &&
                     !state.unlockedOnce)
            {
                // Its LockedState offers Pick Lock and Unlock, not Open (UtilityAbilities: rule 4000 needs Open Locks)
                SetAttribute(obj, "CurrentState", NumericalUtils.uint32ToByteArray(UtilityAbilities.LockedState, 1));
                UtilityAbilities.RegisterLocked(client, state.entity, goid, () =>
                {
                    lock(client.playerData.missionSync)
                    {
                        if(client.playerData.missionProgress!=progress)return;
                        state.unlockedOnce=true;
                        MissionPersistence.Save(client);
                    }
                });
            }
            new ServerPackets().SendSpawnGameObject(client, obj, state.entity);
        }

        internal static void ApplyObjectPose(GameObject obj,MissionObjectState state)
        {
            var pose=MissionObjectPoses.ForPresentation(state);
            SetAttribute(obj,"Position",NumericalUtils.doublesToLtVector3d(pose.X,pose.Y,pose.Z));
            SetAttribute(obj,"Orientation",pose.Orientation);
        }

        private static void SetAttribute(GameObject obj, string name, byte[] value)
        {
            FieldInfo field = obj.GetType().GetField(name);
            if (field?.GetValue(obj) is Attribute attribute)
            {
                attribute.enable();
                attribute.setValue(value);
            }
        }

        /// <summary>Dev (?missionobject): spawns a mission object again at the player's feet, free-standing and unrotated.</summary>
        public static bool MoveObjectToPlayer(WorldClient client, int id)
        {
            MissionProgress progress = client.playerData.missionProgress;
            if (progress == null || !progress.objects.TryGetValue((ushort)id, out MissionObjectState state))
            {
                return false;
            }

            // Fixed admitted poses are immutable; this explicit legacy custom-move tool refuses before touching a view or source.
            if(state.OpenFloor!=null)return false;

            ClientView view = client.viewMan.FindViewForEntity(state.entity);
            if (view != null)
            {
                new ServerPackets().sendDeleteViewPacket(client, view.ViewID);
                client.viewMan.removeViewByViewId(view.ViewID);
            }

            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            state.spot = new StaticWorldObject
            {
                pos_x = x, pos_y = y, pos_z = z, quat = "000000000000000000000000" + "0000803f",
                type = new byte[] { 0, 0, 0, 0 }
            };
            SpawnObject(client, progress, state);
            return true;
        }

        public static void DespawnObjects(WorldClient client, MissionProgress progress)
        {
            PosterBoxFloorProbe.Clear(client);
            foreach (MissionObjectState state in progress.objects.Values)
            {
                ClientView view = client.viewMan.FindViewForEntity(state.entity);
                if (view != null)
                {
                    new ServerPackets().sendDeleteViewPacket(client, view.ViewID);
                    client.viewMan.removeViewByViewId(view.ViewID);
                }
            }

            progress.objects.Clear();
        }

        /// <summary>Walks following NPCs after the player. Called from the mission tick.</summary>
        public static void Follow(WorldClient client, MissionProgress progress, double px, double py, double pz)
        {
            var followers=LivingFollowers(client,progress);
            foreach (Mob mob in followers)
            {
                double dx = px - mob.getXPos(), dz = pz - mob.getZPos(), dy = py - mob.getYPos();
                double flat = Math.Sqrt(dx * dx + dz * dz);
                bool catchUp=flat>FollowSnap||Math.Abs(dy)>=200;
                if (catchUp || flat <= FollowDistance + 50)
                {
                    var occupied=followers.Where(other=>other!=mob).Select(FollowerPosition).ToArray();
                    if(catchUp||occupied.Any(position=>MissionPlacement.NpcOverlap(position,FollowerPosition(mob))))
                        PlaceBeside(mob,px,py,pz,occupied);
                    continue;
                }

                double step = Math.Min(FollowStep, flat - FollowDistance);
                double nx = mob.getXPos() + dx / flat * step, nz = mob.getZPos() + dz / flat * step;
                mob.setXPos(nx);
                mob.setZPos(nz);
                mob.setYPos(py);
                mob.setRotation(MobAggro.YawTowards(nx, nz, px, pz));
                mob.updateAnimation((byte)(flat - step > FollowDistance + 60 ? Mob.Animations.WALK : Mob.Animations.STAND));
            }
        }

        private static Mob[] LivingFollowers(WorldClient client,MissionProgress progress) =>
            progress.following.Select(id=>MissionRuntime.FindNpc(client.playerData,id))
                .Where(mob=>mob!=null&&!mob.getIsDead()).ToArray();

        private static double[] FollowerPosition(Mob mob) => new[]{mob.getXPos(),mob.getYPos(),mob.getZPos()};

        public static void PlaceBeside(Mob mob, double px, double py, double pz, IEnumerable<double[]> occupied=null)
        {
            var player=new[]{px,py,pz};
            if (!MissionPlacement.Resolve((ushort)mob.getDistrict(),new[]{px+150,py,pz+100},player,
                Array.Empty<double[]>(),true,out NavPoint placed,out _,occupied)) return;
            mob.setXPos(placed.x);
            mob.setYPos(placed.y);
            mob.setZPos(placed.z);
            mob.setRotation(MobAggro.YawTowards(placed.x, placed.z, px, pz));
            mob.updateAnimation((byte)Mob.Animations.STAND);
        }

        /// <summary>
        /// The player used an elevator door or panel at (x, z). In a mission's building the operator takes them to the mission
        /// floor, or back down to the street once that floor is done. Returns true if a ride was set off.
        ///
        /// Retail's operator asked first ("I've hacked into the elevator control system. Do you want me to send you to the
        /// right floor?", ID_OPERATOR_MISSION_ELEVATOR) in a modal. Here the client showed that modal from a chat command, but
        /// not when it followed a door's use, and after that it showed none until relogging; so the ride is taken without
        /// asking, and the elevator panel's own floor list isn't used (BuildPanel: its region id is only known for two shafts).
        /// </summary>
        public static bool OnElevator(WorldClient client, StaticWorldObject used)
        {
            return used != null && OnElevator(client, used.pos_x, used.pos_z, used);
        }

        public static bool OnElevator(WorldClient client, double x, double z, StaticWorldObject used = null)
        {
            MissionProgress progress = client.playerData.missionProgress;
            if (progress == null)
            {
                return false;
            }

            double px = 0, py = 0, pz = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref px, ref py, ref pz);

            MissionSite site = progress.sites.LastOrDefault(s => used != null ? MissionElevatorPoses.InShaft(progress,s,used) : MissionElevatorPoses.InShaft(progress,s,x,z));
            if (site == null)
            {
                return false;
            }

            var targetWitness=progress.ElevatorFor(site);
            var npcTarget=MissionNpcInteriorAdmission.ForSite(progress,site);
            var streetTarget=MissionStreetCoverage.ForSite(progress,site);
            var direction=MissionElevatorTrips.Choose(site,used,py,ReferenceEquals(site,progress.site),progress.waitingForExit,
                targetWitness,npcTarget,streetTarget?.Context.Floor,streetTarget?.Context.Lobby);
            if(direction==MissionElevatorDirection.None)return false;
            // Preserve the existing escort readiness rule: a down-ride must not collect
            // distant followers and manufacture their open exit goal.
            if(direction==MissionElevatorDirection.Down&&ReferenceEquals(site,progress.site)&&!progress.waitingForExit&&
                progress.OpenObjectives().Any(o=>o.type==MissionGoalType.Escort&&o.escortTo=="exit")&&
                !ExitEscortRide(client,progress,site,used,px,py,pz))return false;
            bool current=direction==MissionElevatorDirection.Up;
            StaticWorldObject target = current ? site.elevatorDoor : site.lobbyDoor;
            double targetY=targetWitness==null?target.pos_y:(current?targetWitness.Floor[1]:targetWitness.Lobby[1]);
            if(npcTarget!=null)targetY=(current?npcTarget.Floor:npcTarget.Lobby).Position[1];
            if(streetTarget!=null)targetY=(current?streetTarget.Context.Floor:streetTarget.Context.Lobby).Position[1];
            if (Math.Abs(py - targetY) < 200)
            {
                return false; // already on that floor
            }

            client.messageQueue.addRpcMessage(ServerPackets.BuildDialog(0x28000a70, 0x26000014, 0, 1, 0, "",
                current ? ElevatorUpLine : ElevatorDownLine));
            client.FlushQueue();
            Output.WriteDebugLog("[MISSION] Elevator: to " + targetY);
            var rideRequested = System.Diagnostics.Stopwatch.StartNew();
            var stamp=new MissionRideStamp(client,progress);
            DelayedActions.AfterFor(client, 2, () =>
            {
                Output.WriteDebugLog("[MISSION] Elevator callback elapsed ms " + rideRequested.ElapsedMilliseconds);
                MissionTransportState.Run(client, () =>
                {
                    Ride(client, progress, target, site, stamp);
                    return true;
                }, stamp);
            });
            return true;
        }

        // The exit goal cannot complete until the downride commits. Permit that ride while the
        // goal is still open, but only from its current generated floor with its actual followers.
        internal static bool ExitEscortRide(WorldClient client,MissionProgress progress,MissionSite site,StaticWorldObject used,
            double x,double y,double z)
        {
            if(!ReferenceEquals(progress.site,site)||!progress.UsesGeneratedDeparture||progress.waitingForExit||used==null)return false;
            var witness=progress.ElevatorFor(site);
            uint floorKey=witness?.FloorKey??site.elevatorDoor.mxoStaticId;
            double floorY=witness==null?site.elevatorDoor.pos_y:witness.Floor[1];
            var npcFloor=MissionNpcInteriorAdmission.ForSite(progress,site);
            if(npcFloor!=null){floorKey=MissionNpcInteriorPlanning.ReadRaw(npcFloor.Floor.RawDoorJson).mxoStaticId;floorY=npcFloor.Floor.Position[1];}
            var streetFloor=MissionStreetCoverage.ForSite(progress,site);if(streetFloor!=null){floorKey=site.elevatorDoor.mxoStaticId;floorY=streetFloor.Context.Floor.Position[1];}
            return used.metrId==site.elevatorDoor.metrId && used.mxoStaticId==floorKey && Math.Abs(y-floorY)<200 &&
                MissionRuntime.ReadyExitEscort(client,progress,x,y,z);
        }

        public const string ElevatorUpLine = "I've hacked into the elevator control system. Sending you to the right floor.";
        public const string ElevatorDownLine = "I've hacked into the elevator control system. Taking you back down to the street.";

        private static void Ride(WorldClient client, MissionProgress progress, StaticWorldObject target, MissionSite site, MissionRideStamp stamp)
        {
            Output.WriteDebugLog("[MISSION] Elevator callback for " + progress.mission.id + "; current " +
                (client.playerData.missionProgress?.mission.id.ToString() ?? "none"));
            if (client.playerData.missionProgress != progress)
            {
                Output.WriteDebugLog("[MISSION] Elevator ride cancelled: mission changed");
                return;
            }

            // Into the car at the other floor, as the street door's car is: a couple of metres from its door towards the
            // middle of the building. Retail stood players 50 units below a floor after a ride (y 2495 on floor 2545).
            var witness=progress.ElevatorFor(site);
            var measured=witness==null?new MissionOpenFloorResolver.Position(target.pos_x,target.pos_y,target.pos_z):
                MissionElevatorPoses.Position(ReferenceEquals(target,site.elevatorDoor)?witness.Floor:witness.Lobby);
            double dx = site.CentreX - measured.X, dz = site.CentreZ - measured.Z, length = Math.Max(1, Math.Sqrt(dx * dx + dz * dz));
            double x = measured.X + dx / length * 200, y = measured.Y - 50, z = measured.Z + dz / length * 200;
            var npcWitness=MissionNpcInteriorAdmission.ForSite(progress,site);
            if(npcWitness!=null)
            {
                var saved=ReferenceEquals(target,site.elevatorDoor)?npcWitness.Floor:npcWitness.Lobby;
                x=saved.Standing[0];y=saved.Standing[1];z=saved.Standing[2];
            }
            var street=MissionStreetCoverage.ForSite(progress,site);
            if(street!=null){var saved=ReferenceEquals(target,site.elevatorDoor)?street.Context.Floor:street.Context.Lobby;x=saved.Standing[0];y=saved.Standing[1];z=saved.Standing[2];}
            // That spot can be in the gap between the elevator core and the floor, where the client has no nav polygon and
            // lets the player through walls: stand on the nearest polygon to the door instead
            Output.WriteDebugLog("[MISSION] Elevator navigation start");
            if (npcWitness==null&&street==null&&PacketsUtils.PlaceNear((UInt16)client.playerData.getDistrictId(), measured.X, y, measured.Z, out NavLocation car) &&
                !NavMesh.Locate((UInt16)client.playerData.getDistrictId(), x, y, z, out _))
            {
                x = NearestOnMesh(client, measured.X, y, measured.Z, out z);
            }

            Output.WriteDebugLog("[MISSION] Elevator navigation finished");
            stamp.RequireCurrent();
            Teleport(client, x, y, z);
            progress.CommitGeneratedFloor(progress.phaseIndex, site, target);
            OnFloorReached(client,x,y,z);

            client.FlushQueue();
        }

        /// <summary>The nearest spot to (x, z) with a nav polygon at this height, searched outward to 4 m; returns x, sets z.</summary>
        private static double NearestOnMesh(WorldClient client, double x, double y, double z, out double outZ)
        {
            UInt16 metr = (UInt16)client.playerData.getDistrictId();
            for (int radius = 50; radius <= 400; radius += 50)
            {
                for (int step = 0; step < 16; step++)
                {
                    double angle = step * Math.PI / 8, px = x + radius * Math.Cos(angle), pz = z + radius * Math.Sin(angle);
                    if (NavMesh.Locate(metr, px, y, pz, out _))
                    {
                        outZ = pz;
                        return px;
                    }
                }
            }

            outZ = z;
            return x;
        }

        /// <summary>The player took an elevator to another floor: following NPCs come too.</summary>
        public static void OnFloorReached(WorldClient client, double x, double y, double z)
        {
            MissionProgress progress = client.playerData.missionProgress;
            if (progress == null)
            {
                return;
            }

            var occupied=new List<double[]>();
            foreach (Mob mob in LivingFollowers(client,progress))
            {
                PlaceBeside(mob,x,y,z,occupied);
                occupied.Add(FollowerPosition(mob));
            }
        }

        public static void Teleport(WorldClient client, double x, double y, double z)
        {
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
            MissionProxyIntroduction.Arrival(client,x,y,z);
            Output.WriteDebugLog("[MISSION] Teleported to " + x + "," + y + "," + z);
        }

        public static ushort PlayerLevel(WorldClient client)
        {
            byte[] level = client.playerInstance.Level.getValue();
            return (ushort)Math.Max(1, level != null && level.Length > 0 ? level[0] : 1);
        }

        private static double Distance2(double ax, double az, double bx, double bz) => (ax - bx) * (ax - bx) + (az - bz) * (az - bz);
    }
}
