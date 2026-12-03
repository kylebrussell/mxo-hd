using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using hds;
namespace HeadlessClient;
public static partial class Scenarios
{
    private static async Task InteriorAdmissionProof(ScenarioContext context,InteriorAdmissionCase c,bool verifyMeasuredExit=false,bool verifyNpcInterior=false)
    {
        InteriorAdmissionFixture.ValidateReceipts(c); // Before AddPlayerAsync or any fixture SQL mutation.
        var server=context.Server;ServerInstance? coldServer=null;var packetLogs=new List<object>();
        InteriorAdmissionFixture.RequireSource(System.Environment.GetEnvironmentVariable(InteriorAdmissionFixture.ExpectedSourceEnvironment),Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(server.SourceAssembly))));
        var p=await context.AddPlayerAsync(new CharacterSeed("Interior"+c.Organization){Level=c.Level,Experience=(int)PlayerProgression.ExperienceForLevel(c.Level),Organization=c.Organization,
            X=c.X,Y=c.Y,Z=c.Z,Health=5000,MaxHealth=5000,InnerStrength=2000,MaxInnerStrength=2000,CompletedMissions=c.Prerequisites});
        var fields=new JsonSerializerOptions{IncludeFields=true};var proof=new List<object>();string step="prerequisites";Exception? failure=null;
        long baselineXp=0,baselineInfo=0;int initialViews=0,initialSections=0;double[]? actualRideRoot=null;bool npcComplete=false;
        async Task<MissionProgress.SavedState> Saved()
        {
            // Read the exact bytes: the mysql client's text output doubles backslashes, which breaks the witness's embedded source JSON.
            string raw=MissionBoundCabinetFixture.DecodeCheckpointHex(await context.Database.ScalarAsync($"SELECT HEX(payload) FROM char_active_missions WHERE charId={p.CharId}"));
            proof.Add(new{Step=step,RawCheckpoint=raw,RpcCursor=p.World.RpcSnapshot().Count,CreationCursor=p.World.CreationSnapshot().Count});
            var state=JsonSerializer.Deserialize<MissionProgress.SavedState>(raw,fields)!;Check.Equal(c.Mission,state.Mission,"Actual selected mission identity");return state;
        }
        // The staging line ("[MISSION] Phase N at a ...") is written before the tick's checkpoint save, so wait for the saved
        // phase itself before reading the checkpoint (the same harness race as PR1657's restored goal replay).
        async Task<MissionProgress.SavedState> SavedAtPhase(int phase,string what)
        {
            await p.WaitUntilAsync(()=>{string hex=context.Database.ScalarAsync($"SELECT HEX(payload) FROM char_active_missions WHERE charId={p.CharId}").GetAwaiter().GetResult();
                return !string.IsNullOrEmpty(hex)&&JsonSerializer.Deserialize<MissionProgress.SavedState>(MissionBoundCabinetFixture.DecodeCheckpointHex(hex),fields)!.Phase==phase;},what,TimeSpan.FromSeconds(15));
            return await Saved();
        }
        async Task Goal(int goal,int cursor)
        {await p.WaitUntilAsync(()=>p.World.RpcSnapshot().Skip(cursor).Any(r=>BytePattern.Parse($"80 a0 {goal:x2} 06 00 01").IsMatch(r.Bytes)),"authored goal "+goal,TimeSpan.FromSeconds(15));}
        async Task<ViewCreation> Npc(ushort id)
        {
            var s=await Saved();var m=s.Mobs.Single(x=>x.Npc==id);
            await MoveForMissionTest(p,m.X+100,m.Y,m.Z);
            if(verifyNpcInterior)
            {
                // The mission counts as entered only once the player is inside the site (a tick sets it), and the ride's
                // standing point can lie outside it: take the scope from a checkpoint read after walking in, for the same actor.
                NpcInteriorCurrentNpc.CurrentView? current=null;NpcInteriorCurrentNpc.Scope? scope=null;
                await p.WaitUntilAsync(()=>{var entered=Saved().GetAwaiter().GetResult();try{scope=NpcInteriorCurrentNpc.Capture(entered,id);return true;}catch(InvalidDataException){return false;}},"entered owned NPC mission scope after walking in",TimeSpan.FromSeconds(15));
                Check.That(scope!.Phase==s.Phase&&scope.MissionIdentity==s.Identity&&scope.Started==s.Started&&scope.Instance==s.Instance,"Entered scope is the same accepted mission and phase");
                Check.That(scope.Descriptor.Contains("\""+m.Identity+"\""),"Entered scope is the same NPC UUID");
                await p.WaitUntilAsync(()=>{var fresh=Saved().GetAwaiter().GetResult();try{current=NpcInteriorCurrentNpc.Require(p.World.CurrentOwnViewLife(),scope!,fresh);return true;}catch(InvalidDataException){return false;}},"current own-life exact NPC owner/phase/UUID",TimeSpan.FromSeconds(15));
                proof.Add(new{Step=step,Npc=id,Source=m,Current=current});return current!.View;
            }
            bool Match(ViewCreation v)=>v.Name==m.Name&&v.Goid==599&&v.Attributes.TryGetValue("Position",out var pos)&&pos.Length==24&&
                Enumerable.Range(0,3).All(i=>BitConverter.ToDouble(pos,i*8)==new[]{m.X,m.Y,m.Z}[i])&&
                (v.Attributes.TryGetValue("IsEnemy",out var enemy)&&enemy[0]!=0)==!m.Friendly;
            await p.WaitUntilAsync(()=>p.World.CreationSnapshot().Skip(initialViews).Any(Match),"exact current NPC "+id,TimeSpan.FromSeconds(15));
            var view=p.World.CreationSnapshot().Skip(initialViews).Last(Match);proof.Add(new{Step=step,Npc=id,Source=m,view.ViewId,view.SpawnId,Attributes=view.Attributes.ToDictionary(x=>x.Key,x=>Convert.ToHexString(x.Value))});return view;
        }
        uint Lobby(MissionProgress.SavedState s)=>verifyNpcInterior&&MissionNpcInteriorProof.HasCurrent(s)?MissionNpcInteriorProof.Require(s,s.Phase,(ushort)(s.Phase==0?1:6)).Lobby.Key:
            verifyMeasuredExit&&s.ElevatorWitnesses?.SingleOrDefault(w=>w.SiteFingerprint==s.OpenFloorSites![s.OpenFloorCurrentSiteIndex!.Value].Fingerprint) is MissionElevatorWitness elevator?elevator.LobbyKey:
            // A site whose lobby car was corrected from duplicated raw rows (#244, #278) publishes the measured lobby, which no raw row carries; its committed witness names the key.
            DisturbingTrendsFixture.MeasuredLobbyKey(s)??InteriorAdmissionFixture.DoorAt(new[]{"staticObjects_slums_1.csv","staticObjects_slums_2.csv"}.SelectMany(f=>File.ReadLines(Path.Combine(context.RepositoryRoot,"data",f))),s.Exits.Single());
        string PacketPath()=>Path.Combine(server.WorkingDirectory,"PacketLog.txt");
        static bool Free(MissionProgress.SavedObject obj)=>obj.OpenFloor!=null&&obj.OpenFloor.SourceGoid!=obj.Goid;
        static double[] Centre(MissionProgress.SavedObject obj)=>obj.OpenFloor!.Centre;
        bool Body(MissionProgress.SavedObject obj,int cursor)=>InteriorAdmissionFixture.Body(p.World.CreationSnapshot(),cursor,obj.Goid,Centre(obj))!=null;
        void NoEarlyBody(MissionProgress.SavedState state)
        {
            foreach(var obj in state.Objects.Where(Free))Check.That(!Body(obj,initialViews),"No early free prop03 before this floor's arrival");
        }
        async Task ReceiptBodies(MissionProgress.SavedState state,int packetCursor,double[] root,int viewCursor)
        {
            var free=state.Objects.Where(Free).ToArray();if(free.Length==0)return;
            // Stay stationary: no client position aid may satisfy the alternative walk-interest path here.
            await p.WaitUntilAsync(()=>free.All(obj=>Body(obj,viewCursor)),"First prop03 after stationary actual arrival receipt",TimeSpan.FromSeconds(15));
            string raw=InteriorAdmissionDeliveryProof.Read(PacketPath());
            foreach(var obj in free)
            {
                var receipt=InteriorAdmissionDeliveryProof.Require(raw,p.CharId,packetCursor,root,obj.Goid,Centre(obj));
                proof.Add(new{Step=step,ArrivalReceipt=receipt,obj.Id,RawSource=obj.Spot,FixedPlacement=obj.OpenFloor,Stationary=true,ReceiptIsNotRoomReady=true});
            }
        }
        void RetainPackets(string label)
        {
            string raw=InteriorAdmissionDeliveryProof.Read(PacketPath());
            string path=Path.Combine(Path.GetTempPath(),"mxo-"+c.Name+"-"+context.Database.Name+"-"+label+"-PacketLog.txt");File.WriteAllText(path,raw);
            packetLogs.Add(new{Label=label,Path=path,server.ProcessId,Sha256=Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(raw)))});
        }
        async Task Ride(bool enter,MissionProgress.SavedState? source=null)
        {
            var s=source??await Saved();var door=s.Waypoints.Single();var lobby=s.Exits.Single();
            var npc=verifyNpcInterior&&MissionNpcInteriorProof.HasCurrent(s)?MissionNpcInteriorProof.Require(s,s.Phase,(ushort)(s.Phase==0?1:6)):null;
            double[] pose=npc!=null?(enter?npc.Lobby.Standing!:npc.Floor.Standing!):enter?lobby:new[]{door.x,door.y,door.z};uint key=enter?Lobby(s):BitConverter.ToUInt32(Convert.FromHexString(door.doorHex),0);
            await MoveForMissionTest(p,pose[0],npc!=null?pose[1]:pose[1]-50,pose[2]);
            if(npc!=null)Check.Equal(npc.Raw,MissionNpcInteriorProof.Require(await Saved(),s.Phase,(ushort)(s.Phase==0?1:6)).Raw,"NPC accepted phase/site/witness unchanged after movement before request");
            if(enter)NoEarlyBody(s);
            int arrivalViews=p.World.CreationSnapshot().Count;
            int packetCursor=InteriorAdmissionDeliveryProof.Read(PacketPath()).Count(ch=>ch==10);
            int cursor=p.World.RpcSnapshot().Count,log=server.DebugLog().Length,requestViews=verifyNpcInterior?p.World.ViewSnapshot().Count:0;var requestLife=verifyNpcInterior?p.World.CurrentOwnViewLife():null;
            p.SkipReceived();string request=$"80 c8 {WireFormat.ToHex(BitConverter.GetBytes(key))} 03 00";p.SendRpc(request);
            if(door.y!=lobby[1])await p.WaitUntilAsync(()=>server.DebugLog()[log..].Contains("[MISSION] Teleported to "),"ordinary static-door ride commit",TimeSpan.FromSeconds(15));
            var arrived=Regex.Matches(server.DebugLog()[log..],@"\[MISSION\] Teleported to ([-\d.]+),([-\d.]+),([-\d.]+)").LastOrDefault();
            if(arrived!=null)actualRideRoot=Enumerable.Range(1,3).Select(i=>double.Parse(arrived.Groups[i].Value,CultureInfo.InvariantCulture)).ToArray();
            proof.Add(new{Step=step,Enter=enter,DoorKey=key,Request=request,RpcCursor=cursor,RideLog=server.DebugLog()[log..]});
            if(npc!=null)
            {
                var requested=enter?npc.Lobby:npc.Floor;var destination=enter?npc.Floor:npc.Lobby;NpcInteriorComputerState.DoorObservation? overlay=null;NpcInteriorComputerState.Teleport? teleport=null;
                await p.WaitUntilAsync(()=>{try{var life=p.World.CurrentOwnViewLife();overlay=NpcInteriorComputerState.CurrentDoor(life,requested);teleport=NpcInteriorComputerState.FreshTeleport(life,requestLife!,requestViews,destination.Standing!);return true;}catch(InvalidDataException){return false;}},"current typed own-GO NPC door plus fresh same-target teleport",TimeSpan.FromSeconds(15));
                Check.That(actualRideRoot!=null&&actualRideRoot.SequenceEqual(destination.Standing!),"Actual ordinary NPC ride equals exact saved opposite Standing");
                proof.Add(new{Step=step,NpcWitness=npc,Requested=requested,Destination=destination,Overlay=overlay,Preexisting=overlay!.Capability.Birth<requestViews,FreshTeleport=teleport,RequestSectionCursor=requestViews,ActualRideRoot=actualRideRoot,NativeHoverProven=false});
            }
            if(verifyMeasuredExit&&s.ElevatorWitnesses?.SingleOrDefault(w=>w.SiteFingerprint==s.OpenFloorSites![s.OpenFloorCurrentSiteIndex!.Value].Fingerprint) is MissionElevatorWitness measured)
            {
                var expected=enter?measured.Lobby:measured.Floor;string quaternion=enter?measured.LobbyQuaternion:measured.FloorQuaternion;
                ViewCreation? overlay=null;
                if(verifyNpcInterior)
                {
                    ushort goid=enter?MissionNpcInteriorProof.RawGoidForKnownKey(new[]{"staticObjects_slums_1.csv","staticObjects_slums_2.csv"}.SelectMany(f=>File.ReadLines(Path.Combine(context.RepositoryRoot,"data",f))),key):BitConverter.ToUInt16(s.SiteDoors[s.OpenFloorCurrentSiteIndex!.Value].type);
                    var selected=new MissionNpcInteriorProof.Door(key,goid,expected,quaternion,null,"");NpcInteriorComputerState.DoorObservation? current=null;NpcInteriorComputerState.Teleport? teleport=null;
                    await p.WaitUntilAsync(()=>{try{var life=p.World.CurrentOwnViewLife();current=NpcInteriorComputerState.CurrentDoor(life,selected);if(actualRideRoot==null)return false;teleport=NpcInteriorComputerState.FreshTeleport(life,requestLife!,requestViews,actualRideRoot);return true;}catch(InvalidDataException){return false;}},"current typed measured door plus fresh same-target teleport",TimeSpan.FromSeconds(15));
                    overlay=current!.View;proof.Add(new{Step=step,CurrentMeasuredDoor=current,Preexisting=current.Capability.Birth<requestViews,FreshTeleport=teleport,RequestSectionCursor=requestViews});
                }
                else await p.WaitUntilAsync(()=>(overlay=p.World.CreationSnapshot().Skip(arrivalViews).LastOrDefault(v=>new ushort[]{417,419}.Contains(v.Goid)&&v.Attributes.TryGetValue("Position",out var pos)&&pos.Length==24&&Enumerable.Range(0,3).All(i=>BitConverter.ToDouble(pos,i*8)==expected[i])))!=null,"ordinary requested measured door03 overlay",TimeSpan.FromSeconds(15));
                Check.Equal(quaternion.ToUpperInvariant(),Convert.ToHexString(overlay!.Attributes["Orientation"]),"Ordinary door overlay uses the selected-region quaternion");
                if(enter)
                {
                    var route=s.Objects.First(o=>o.OpenFloor!=null).OpenFloor!.Route;
                    Check.That(actualRideRoot!=null&&actualRideRoot.SequenceEqual(route.Take(3)),"Actual ordinary entry equals immutable planner Root");
                }
                proof.Add(new{Step=step,MeasuredDoor=measured,ActualRequestedKey=key,ActualDoorView=overlay.ViewId,ActualDoorSpawn=overlay.SpawnId,ActualDoorAttributes=overlay.Attributes.ToDictionary(x=>x.Key,x=>Convert.ToHexString(x.Value)),ActualRideRoot=actualRideRoot});
            }
            if(enter&&s.Objects.Any(Free))
            {
                Check.That(arrived!=null&&actualRideRoot!=null,"Free-prop receipt case requires its actual ordinary Ride root");
                await ReceiptBodies(s,packetCursor,actualRideRoot!,arrivalViews);
            }
        }
        async Task InitialNpcs(MissionProgress.SavedState s)
        {
            SectorProperties.Load(Path.Combine(context.RepositoryRoot,"data","sector_properties.csv"));NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot,"data","navmesh"));
            foreach(var m in s.Mobs.Where(m=>(verifyMeasuredExit ? m.Hostile||(s.Phase==0?m.Npc==1:new ushort[]{2,3,4,5}.Contains(m.Npc)) : c==InteriorAdmissionFixture.ZionSourceDomain ? s.Phase==1&&(m.Hostile||m.Npc==1) : m.Phase==s.Phase)&&!m.Dead))
            {
                Check.That(NavMesh.Locate(1,m.X,m.Y,m.Z,out var nav),"Initial admitted NPC is on actual NAV: "+m.Name);
                Check.Equal(nav.floorY+95,m.Y,"Initial NPC standing height uses its actual NAV floor");
                ViewCreation? initialBody=null;
                await p.WaitUntilAsync(()=>(initialBody=p.World.CreationSnapshot().Skip(initialViews).LastOrDefault(v=>v.Goid==599&&v.Name==m.Name&&v.Attributes.TryGetValue("Position",out var pos)&&pos.Length==24&&Enumerable.Range(0,3).All(i=>BitConverter.ToDouble(pos,i*8)==new[]{m.X,m.Y,m.Z}[i])))!=null,"actual03 initial NPC at saved NAV pose: "+m.Name,TimeSpan.FromSeconds(15));
                proof.Add(new{Step=step,InitialNpc=m,NavFloor=nav.floorY,InitialView=initialBody!.ViewId,InitialSpawn=initialBody.SpawnId,Attributes=initialBody.Attributes.ToDictionary(x=>x.Key,x=>Convert.ToHexString(x.Value)),Scope="Saved and actual03 initial NPC position/NAV; native rendering/clearance unproven"});
            }
            if((c==InteriorAdmissionFixture.Machines||verifyMeasuredExit)&&s.Phase==1)Check.That(new ushort[]{3,5}.All(id=>s.Mobs.Any(m=>m.Npc==id)),"Wong and Park are in actual admitted checkpoint");
            await Task.CompletedTask;
        }
        try
        {
            Check.That(!c.Prerequisites.Contains(c.Mission),"No selected completion seeded");
            Check.Equal((long)c.Prerequisites.Distinct().Count(),await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId={p.CharId}"),"Only earlier receipts installed before Margin, as in NativeQa");
            step="normal-entry-and-offer";await p.EnterWorldAsync();
            if(verifyNpcInterior)await p.WaitUntilAsync(()=>new byte[]{0xe5,0xe4}.All(op=>p.World.RpcSnapshot().Any(r=>r.Bytes.Length==10&&r.Bytes[0]==0x80&&r.Bytes[1]==op&&BitConverter.ToUInt32(r.Bytes,6)==0)),"Actual preoffer wallet baselines",TimeSpan.FromSeconds(10));
            baselineXp=await context.Database.LongAsync($"SELECT exp FROM characters WHERE charId={p.CharId}");baselineInfo=await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}");
            if(verifyNpcInterior)foreach(var expected in new[]{(Code:(byte)0xe5,Value:baselineXp),(Code:(byte)0xe4,Value:baselineInfo)})Check.Equal(expected.Value,(long)BitConverter.ToUInt32(p.World.RpcSnapshot().First(r=>r.Bytes.Length==10&&r.Bytes[0]==0x80&&r.Bytes[1]==expected.Code&&BitConverter.ToUInt32(r.Bytes,6)==0).Bytes,2),"Actual preoffer wire/SQL baseline agrees");
            int offer=p.World.RpcSnapshot().Count;p.SkipReceived();p.SendRpc($"80 94 05 00 {c.Organization:x2}");await p.WaitForRpcAsync("80 97 05 00");
            int index=MissionContactChoice.CriticalIndex(p.World.RpcSnapshot().Skip(offer).Select(r=>r.Bytes),c.Title);
            p.SendRpc($"80 98 06 00 {Le((ushort)index)} 01 02 00");await p.WaitForRpcAsync("80 99");initialViews=p.World.CreationSnapshot().Count;initialSections=p.World.ViewSnapshot().Count;
            p.SendRpc("80 9b 07 00 01");await p.WaitForRpcAsync("80 9e 00");var accepted=await Saved();Check.Equal(0,accepted.Phase,"Normal acceptance begins first phase");
            proof.Add(new{Step=step,Origin=new[]{c.X,c.Y,c.Z},c.LayoutSeed,OriginalNativeDoor=c.OriginalDoor,OriginalNativeSource=c.OriginalSource,OfferCursor=offer,SelectedIndex=index,OfferRpcs=p.World.RpcSnapshot().Skip(offer).Select(r=>r.Hex).ToArray(),Qualification="Historical native tuple and current filtered acceptance remain separately attributed"});
            NoEarlyBody(accepted);
            step="ordinary-first-floor-entry";await Ride(true);var firstSite=await Saved();await InitialNpcs(firstSite);
            if(c.TargetPhase>0)
            {
                step="ordinary-first-phase-goals";int cursor=p.World.RpcSnapshot().Count;
                int nextViews=p.World.CreationSnapshot().Count,nextSections=p.World.ViewSnapshot().Count;
                if(c==InteriorAdmissionFixture.ZionSourceDomain)
                {
                    var obj=firstSite.Objects.Single();Check.That(obj.OpenFloor!=null,"First junction has its committed witness");
                    var witness=MissionOpenFloorWitness.Read(JsonSerializer.SerializeToElement(obj.OpenFloor,fields));
                    witness.Require(c.Mission,0,1,obj.Spot.mxoStaticId,BitConverter.ToUInt16(obj.Spot.type,0),obj.Goid);
                    var route=witness.Route.ToArray();for(int i=0;i<route.Length;i+=3)await MoveForMissionTest(p,route[i],route[i+1],route[i+2]);
                    ViewCreation? body=null;await p.WaitUntilAsync(()=>(body=InteriorAdmissionFixture.Body(p.World.CreationSnapshot(),initialViews,obj.Goid,witness.Centre.ToArray()))!=null,"current first junction body",TimeSpan.FromSeconds(15));
                    byte use=ObjectStates.UseNumber(obj.Goid,"Open")??throw new ScenarioFailure("No normal Box Open");
                    cursor=p.World.RpcSnapshot().Count;p.SendRpc($"80 c7 {MissionNpcId(body!)} {use:x2} 00");await Goal(1,cursor);
                    var done=await Saved();Check.Equal(0,done.Phase,"First junction waits for actual exit");Check.That(done.Done.Contains(1),"First junction goal persisted");
                    proof.Add(new{Step=step,FirstSource=obj.Spot,FirstPlacement=obj.OpenFloor,FirstCheckpoint=done,GoalCursor=cursor});
                }
                else
                {
                    var first=await Npc(1);cursor=p.World.RpcSnapshot().Count;
                    p.SendRpc($"80 c7 {MissionNpcId(first)} 09 00");await Goal(1,cursor);
                }
                if(c.Mission==301203)
                {
                    var fortuna=await Npc(2);cursor=p.World.RpcSnapshot().Count;await DefeatMissionNpc(p,fortuna);await Goal(2,cursor);
                    var alpha=await Npc(1);cursor=p.World.RpcSnapshot().Count;nextViews=p.World.CreationSnapshot().Count;nextSections=p.World.ViewSnapshot().Count;p.SendRpc($"80 c7 {MissionNpcId(alpha)} 09 00");await Goal(3,cursor);
                }
                step="ordinary-exit-to-admitted-second-phase";await Ride(false,firstSite);
                await p.WaitUntilAsync(()=>server.DebugLog().Contains("[MISSION] Phase 2 at a"),"actual second phase staging",TimeSpan.FromSeconds(15));
                initialViews=nextViews;initialSections=nextSections;var next=await SavedAtPhase(1,"actual second phase admitted durably");Check.Equal(1,next.Phase,"Actual second phase admitted durably");
                NoEarlyBody(next);
                step="ordinary-second-floor-entry";await Ride(true);
            }
            step="target-initial-placements";var target=await Saved();Check.Equal(c.TargetPhase,target.Phase,"Actual target phase");await InitialNpcs(target);
            if(c==InteriorAdmissionFixture.ZionSourceDomain)
            {
                Check.Equal(4,target.Mobs.Count(m=>m.Hostile&&!m.Dead),"Actual current second-junction hostile membership");
                Check.Equal(1,target.Mobs.Count(m=>m.Npc==1&&!m.Dead),"Actual current Dick Lange");
            }
            if(c.Mission==201202)
            {
                Check.Equal(3,target.Objects.Count,"Poster first phase retains all three authored objects");
                proof.Add(new{PositiveCompatibility="Original native-passed floor is tested separately at its exact tuple offline; this normal acceptance uses the current eligible site pool, without forcing that floor",ActualDoor=target.Waypoints.Single().doorHex,ActualSources=target.Objects.Select(o=>o.Spot.mxoStaticId).ToArray(),HistoricalDoor=c.OriginalDoor,HistoricalSources=c.OriginalSources});
            }
            string FixedSet(MissionProgress.SavedState s)=>JsonSerializer.Serialize(s.Objects.OrderBy(o=>o.Id).Select(o=>new{o.Id,o.Spot,o.Goid,o.OpenFloor}),fields);
            string SiteSet(MissionProgress.SavedState s)=>JsonSerializer.Serialize(new{s.SiteDoors,s.OpenFloorSites,s.OpenFloorCurrentSiteIndex,s.Waypoints,s.Exits},fields);
            string originalSet=FixedSet(target),originalSite=SiteSet(target);
            if(c.Mission==101209&&target.Objects.Any(Free))
            {
                step="zion-save-before-cold-restore";p.SkipReceived();p.SendChat("?save");await p.WaitForRpcAsync("2e 07");
                var beforeCold=await Saved();string fixedBefore=FixedSet(beforeCold),siteBefore=SiteSet(beforeCold);
                string rawBefore=await context.Database.ScalarAsync($"SELECT payload FROM char_active_missions WHERE charId={p.CharId}");
                string ownedBefore=JsonSerializer.Serialize(beforeCold.Items,fields);
                long xpBefore=await context.Database.LongAsync($"SELECT exp FROM characters WHERE charId={p.CharId}"),infoBefore=await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}");
                string account=await context.Database.ScalarAsync($"SELECT username FROM users JOIN characters USING(userId) WHERE charId={p.CharId}");
                string handle=p.Handle;int oldPid=server.ProcessId;RetainPackets("original");
                proof.Add(new{Step="original-server-before-cold",server.ProcessId,SourceAssembly=server.SourceAssembly,Debug=server.DebugLog(),Output=server.FullOutput(),Rpc=p.World.RpcSnapshot().Select(v=>v.Hex).ToArray(),Views=p.World.ViewSnapshot().Select(Convert.ToHexString).ToArray(),Problems=p.World.Problems.ToArray()});
                Check.Equal(0,p.World.Problems.Count,"Original parser healthy before cold replacement");p.Dispose();server.Dispose();
                coldServer=await ServerInstance.StartAsync(context.RepositoryRoot,context.Database.Name,InteriorAdmissionFixture.Environment(c));server=coldServer;
                InteriorAdmissionFixture.RequireSource(System.Environment.GetEnvironmentVariable(InteriorAdmissionFixture.ExpectedSourceEnvironment),Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(server.SourceAssembly))));
                p=await HeadlessPlayer.LoginAsync(server.Address,account,handle);initialViews=0;initialSections=0;
                step="zion-cold-stationary-introduction";await p.EnterWorldAsync();await p.WaitForRpcAsync("80 9c");
                await ReceiptBodies(beforeCold,0,actualRideRoot!,0);
                var afterCold=await Saved();
                Check.Equal(beforeCold.Identity,afterCold.Identity,"Cold restore retains actual mission identity");Check.Equal(beforeCold.Started,afterCold.Started,"Cold restore retains start time");
                Check.Equal(beforeCold.Phase,afterCold.Phase,"Cold restore retains phase");Check.Equal(beforeCold.Instance,afterCold.Instance,"Cold restore retains current instance");
                Check.Equal(fixedBefore,FixedSet(afterCold),"Cold restore retains exact source/DTO/pose set");Check.Equal(siteBefore,SiteSet(afterCold),"Cold restore retains site and history");
                Check.Equal(ownedBefore,JsonSerializer.Serialize(afterCold.Items,fields),"Cold restore retains item ownership");
                Check.Equal(xpBefore,await context.Database.LongAsync($"SELECT exp FROM characters WHERE charId={p.CharId}"),"No cold restore XP award");Check.Equal(infoBefore,await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}"),"No cold restore cash award");
                proof.Add(new{Step=step,OldPid=oldPid,NewPid=server.ProcessId,RawBefore=rawBefore,RawAfter=await context.Database.ScalarAsync($"SELECT payload FROM char_active_missions WHERE charId={p.CharId}"),ColdStationary=true});
                target=afterCold;originalSet=FixedSet(target);originalSite=SiteSet(target);
            }

            int mainframeGoalCursor=p.World.RpcSnapshot().Count;
            if(c.Mission==301206)
            {
                Check.That(c.Prerequisites.All(id=>id!=301206)&&c.Prerequisites.Distinct().Count()==c.Prerequisites.Length,"Mainframe only earlier unique receipts");
                step="mainframe-normal-talk-give";var npc=await Npc(1);int cursor=p.World.RpcSnapshot().Count;
                p.SendRpc($"80 c7 {MissionNpcId(npc)} 09 00");await Goal(1,cursor);
                npc=await Npc(1);Check.That(npc.Attributes.TryGetValue("TakerActiveTracker",out var tracker)&&tracker.Any(x=>x!=0),"Churyumov offers ordinary Give");
                cursor=p.World.RpcSnapshot().Count;p.SendRpc($"80 c7 {MissionNpcId(npc)} 0e 00");await Goal(2,cursor);
            }
            for(int objectId=1;objectId<=c.Objects;objectId++)
            {
            var obj=target.Objects.Single(x=>x.Id==objectId);
            string originalSource=JsonSerializer.Serialize(obj.Spot,fields),originalWitness=JsonSerializer.Serialize(obj.OpenFloor,fields);
            Check.That(actualRideRoot!=null,"Target floor has an actual ordinary ride root");
            double[] centre,standing,route;string quaternion;bool free=obj.OpenFloor!=null;
            if(free)
            {
                var w=MissionOpenFloorWitness.Read(JsonSerializer.SerializeToElement(obj.OpenFloor,fields));w.Require(c.Mission,c.TargetPhase,objectId,obj.Spot.mxoStaticId,BitConverter.ToUInt16(obj.Spot.type,0),obj.Goid);
                centre=w.Centre.ToArray();standing=w.Standing.ToArray();route=w.Route.ToArray();quaternion=w.Quaternion;
                Check.That(actualRideRoot!.SequenceEqual(route.Take(3)),"Actual ordinary ride equals the committed free-prop route root");
            }
            else
            {
                Check.Equal(obj.Goid,BitConverter.ToUInt16(obj.Spot.type,0),"A missing free-prop witness is allowed only for an already-bound native object");
                Check.That(NavMesh.Locate(1,actualRideRoot![0],actualRideRoot[1],actualRideRoot[2],out var boundRoot),"Bound-native actual ride root NAV");
                centre=new[]{obj.Spot.pos_x,obj.Spot.pos_y,obj.Spot.pos_z};quaternion=obj.Spot.quat;
                Check.That(NavMesh.Project(1,centre[0]+100,boundRoot.floorY+95,centre[2],out var approach,maxDistance:300,reachableFrom:actualRideRoot),"Bound-native approach uses current root-connected NAV");
                Check.That(approach.location.indoors==boundRoot.indoors&&approach.location.sector==boundRoot.sector&&approach.location.region==boundRoot.region,"Bound-native approach stays inside the actual arrival interior");
                standing=approach.Position;route=actualRideRoot.Concat(standing).ToArray();
                proof.Add(new{Step=step,BoundNative=true,obj.Goid,obj.Spot.mxoStaticId,SourceCentre=centre,NavStanding=standing,Scope="Existing native object, NAV approach only; no generated footprint/static-route witness or native walking/picking proof"});
            }
            Check.That(NavMesh.Locate(1,route[0],route[1],route[2],out var rootNav),"Actual root is NAV");Check.Equal(rootNav.floorY+95,route[1],"Root uses actual floor standing height");
            foreach(var npc in target.Mobs.Where(m=>(c==InteriorAdmissionFixture.ZionSourceDomain ? target.Phase==1&&(m.Hostile||m.Npc==1) : m.Phase==target.Phase)&&!m.Dead))
            {Check.That(NavMesh.Locate(1,npc.X,npc.Y,npc.Z,out var npcNav),"Target NPC remains on NAV");Check.Equal(rootNav.floorY,npcNav.floorY,"Target NPC and admitted root are on the same actual floor");
             Check.Equal(rootNav.indoors,npcNav.indoors,"Target NPC and root share NAV space kind");
             if(rootNav.indoors){Check.Equal(rootNav.sector,npcNav.sector,"Target NPC shares root interior sector");Check.Equal(rootNav.region,npcNav.region,"Target NPC shares root interior placement");}}
            if(c.Mission==301203){step="ordinary-Rhett-talk";var rhett=await Npc(4);int cursor=p.World.RpcSnapshot().Count;p.SendRpc($"80 c7 {MissionNpcId(rhett)} 09 00");await Goal(6,cursor);}
            step="published-route-and-actual-body";int routeRpc=p.World.RpcSnapshot().Count,routeViews=p.World.ViewSnapshot().Count;
            for(int i=0;i<route.Length;i+=3)await MoveForMissionTest(p,route[i],route[i+1],route[i+2]);
            int poseSave=p.World.RpcSnapshot().Count;p.SkipReceived();p.SendChat("?save");await p.WaitForRpcAsync("2e 07");
            string actualPose=await context.Database.ScalarAsync($"SELECT CONCAT(x+0e0,',',y+0e0,',',z+0e0) FROM characters WHERE charId={p.CharId}");
            Check.That(actualPose.Split(',').Select(x=>double.Parse(x,CultureInfo.InvariantCulture)).SequenceEqual(standing),"QA save/client movement evidence reaches the exact approach before authored action");
            proof.Add(new{Step=step,ObjectId=objectId,FreeProp=free,RequestedStanding=standing,PersistedActorPose=actualPose,RouteRpcCursor=routeRpc,RouteViewCursor=routeViews,PoseSaveCursor=poseSave,
                MovementRpcs=p.World.RpcSnapshot().Skip(routeRpc).Select(r=>r.Hex).ToArray(),ClientViews=p.World.ViewSnapshot().Skip(routeViews).Select(Convert.ToHexString).ToArray(),Scope="Disclosed movement plus save barrier, no SQL pose overwrite or native walking claim"});
            ViewCreation? body=null;await p.WaitUntilAsync(()=>(body=InteriorAdmissionFixture.Body(p.World.CreationSnapshot(),initialViews,obj.Goid,centre))!=null,"actual03 target body at unchanged centre",TimeSpan.FromSeconds(15));
            Check.Equal(quaternion.ToUpperInvariant(),Convert.ToHexString(body!.Attributes["Orientation"]),"Actual03 target full quaternion");
            var at=await Saved();var current=at.Objects.Single(x=>x.Id==objectId);Check.Equal(originalSet,FixedSet(at),"Whole authored fixed source/DTO set survives each approach");Check.Equal(originalSite,SiteSet(at),"Exact accepted site/history/waypoint survive each approach");Check.Equal(originalSource,JsonSerializer.Serialize(current.Spot,fields),"Approach never rewrites raw source");Check.Equal(originalWitness,JsonSerializer.Serialize(current.OpenFloor,fields),"Approach never replans fixed placement");
            if(c.Mission==301206)
            {
                step="mainframe-authored-escort";
                double D2(double[] point)=>Enumerable.Range(0,3).Sum(i=>(point[i]-centre[i])*(point[i]-centre[i]));
                Check.That(D2(standing)<=MissionRuntime.EscortArrivalUnits*MissionRuntime.EscortArrivalUnits,"Published standing satisfies actual object escort radius700, independently of usable400");
                await Goal(3,mainframeGoalCursor);var arrived=await Saved();var follower=arrived.Mobs.Single(m=>m.Npc==1&&!m.Dead);
                Check.That(D2(new[]{follower.X,follower.Y,follower.Z})<=MissionRuntime.EscortArrivalUnits*MissionRuntime.EscortArrivalUnits,"Living Churyumov also reaches actual object escort radius700");
                Check.Equal(originalSource,JsonSerializer.Serialize(arrived.Objects.Single(o=>o.Id==objectId).Spot,fields),"Escort preserves source");
                Check.Equal(originalWitness,JsonSerializer.Serialize(arrived.Objects.Single(o=>o.Id==objectId).OpenFloor,fields),"Escort preserves witness");
                Check.Equal(1,p.World.RpcSnapshot().Skip(mainframeGoalCursor).Count(r=>BytePattern.Parse("80 a0 03 06 00 01").IsMatch(r.Bytes)),"Escort goal emitted exactly once");
                Check.Equal(0L,await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId={p.CharId} AND missionId=301206"),"Narrow escort proof stops before ordinary exit, no mission receipt");
                Check.Equal(baselineXp,await context.Database.LongAsync($"SELECT exp FROM characters WHERE charId={p.CharId}"),"No mission or kill XP in narrow escort proof");
                Check.Equal(baselineInfo,await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}"),"No mission or corpse cash in narrow escort proof");
                Check.Equal(0,p.World.Problems.Count,"Mainframe parser healthy");
                proof.Add(new{Step=step,PublishedStanding=standing,Centre=centre,EscortRadius=MissionRuntime.EscortArrivalUnits,Follower=new[]{follower.X,follower.Y,follower.Z},RawSource=originalSource,Witness=originalWitness,body.ViewId,body.SpawnId,NativeWalkProven=false});
                continue;
            }
            string action=c.Item==0?"Open":"Take";byte use=ObjectStates.UseNumber(body.Goid,action)??throw new ScenarioFailure("No actual authored native use: "+action);
            var npcComputerState=verifyNpcInterior&&MissionStaging.IsComputer(body.Goid)?NpcInteriorComputerState.Capture(p.World.CurrentOwnViewLife(),body).Capability:null;
            uint EnabledState()
            {
                if(npcComputerState!=null)return NpcInteriorComputerState.Read(p.World.CurrentOwnViewLife(),npcComputerState);
                uint state=body.Attributes.TryGetValue("CurrentState",out var initialState)?BitConverter.ToUInt32(initialState):ObjectStates.DefaultState(body.Goid);byte[] prefix=WireFormat.FromHex($"{Le(body.ViewId)} 01 08");
                foreach(byte[] section in p.World.ViewSnapshot().Skip(initialSections))for(int offset=BytePattern.IndexOf(section,prefix,0);offset>=0;offset=BytePattern.IndexOf(section,prefix,offset+1))
                    if(offset+prefix.Length+4<=section.Length)state=BitConverter.ToUInt32(section,offset+prefix.Length);
                return state;
            }
            await p.WaitUntilAsync(()=>ObjectStates.Offered(body.Goid,EnabledState()).Contains(use),"actual enabled native target action "+action,TimeSpan.FromSeconds(10));
            step="ordinary-authored-target-interaction";int goalCursor=p.World.RpcSnapshot().Count;p.SkipReceived();p.SendRpc($"80 c7 {MissionNpcId(body)} {use:x2} 00");await Goal(c.Objects==3?objectId:c.Goal,goalCursor);
            var after=await Saved();
            Check.Equal(target.Identity,after.Identity,"Authored interaction retains selected mission identity");Check.Equal(target.Started,after.Started,"Authored interaction retains acceptance time");
            Check.That(target.EverDone.All(after.EverDone.Contains),"Earned prior goal history is retained across automatic phase advancement");
            int oldSites=target.OpenFloorSites?.Length??0;
            Check.Equal(JsonSerializer.Serialize(target.OpenFloorSites,fields),JsonSerializer.Serialize(after.OpenFloorSites?.Take(oldSites).ToArray(),fields),"Original admitted site history remains retained after interaction");
            if(after.Phase==target.Phase){Check.Equal(originalSet,FixedSet(after),"Same-phase interaction retains original source/fixed DTOs");Check.Equal(originalSite,SiteSet(after),"Same-phase interaction retains exact site");}
            if(c.Item!=0)Check.That(after.Items.ContainsKey(c.Item),"Actual Search earned the owned item");
            Check.Equal(1,p.World.RpcSnapshot().Skip(goalCursor).Count(r=>BytePattern.Parse($"80 a0 {(c.Objects==3?objectId:c.Goal):x2} 06 00 01").IsMatch(r.Bytes)),"Authored current goal tick emitted once");
            Check.Equal(0,p.Received("80 a2 00").Count,"Narrow admission proof did not complete selected mission");
            Check.That(!p.World.RpcSnapshot().Any(r=>r.Bytes.Length==10&&r.Bytes[0]==0x80&&r.Bytes[1]==0xe6&&BitConverter.ToUInt32(r.Bytes,6)==2),"No mission XP gain in narrow partial proof");
            Check.Equal(0L,await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId={p.CharId} AND missionId={c.Mission}"),"No selected receipt granted or falsely completed");
            long expectedKill=c.Mission==301203?19204:0;Check.Equal(baselineXp+expectedKill,await context.Database.LongAsync($"SELECT exp FROM characters WHERE charId={p.CharId}"),"Only actual Fortuna kill XP, no mission award");Check.Equal(baselineInfo,await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}"),"No pocket or mission information awarded");
            if(coldServer!=null)Check.That(!new[]{"Packet handling failed","Visibility pass failed","Unhandled exception","[MISSION] Tick failed"}.SelectMany(server.OutputLines).Any(),"Cold replacement server has no unacknowledged harness diagnostics");
            Check.Equal(0,p.World.Problems.Count,"Admission proof healthy parser");proof.Add(new{Step=step,ObjectId=objectId,GoalCursor=goalCursor,AuthoredAction=action,Use=use,body.ViewId,body.SpawnId,InitialRawSource=originalSource,InitialWitness=originalWitness,WholeInitialSet=originalSet,InitialSite=originalSite,CurrentPhase=after.Phase,AutomaticPhaseAdvance=after.Phase!=c.TargetPhase,OwnedItems=after.Items,NarrowProofOnly=true});
            }
            if(verifyMeasuredExit)
            {
                step="measured-ordinary-operations-post-exit";var beforeExit=await Saved();
                Check.Equal(c.TargetPhase,beforeExit.Phase,"Take waits for real operations-post departure");
                var measured=beforeExit.ElevatorWitnesses?.SingleOrDefault(w=>w.SiteFingerprint==beforeExit.OpenFloorSites![beforeExit.OpenFloorCurrentSiteIndex!.Value].Fingerprint);
                Check.That(measured!=null,"Normal offer selected an audited corrected pose; no source or site was forced");
                string rawSet=JsonSerializer.Serialize(beforeExit.Objects,fields);string rawSites=JsonSerializer.Serialize(beforeExit.OpenFloorSites,fields);
                int exitCursor=p.World.RpcSnapshot().Count;await Ride(false,beforeExit);
                await p.WaitUntilAsync(()=>server.DebugLog().Contains("[MISSION] Phase 3"),"normal operations-post exit advances delivery phase",TimeSpan.FromSeconds(20));
                var afterExit=await SavedAtPhase(c.TargetPhase+1,"measured door exit saved one authored phase later");Check.Equal(c.TargetPhase+1,afterExit.Phase,"Actual measured door exit advances one authored phase");
                Check.Equal(rawSites,JsonSerializer.Serialize(afterExit.OpenFloorSites?.Take(beforeExit.OpenFloorSites!.Length).ToArray(),fields),"Exit preserves exact raw source site history");
                Check.Equal(0L,await context.Database.LongAsync($"SELECT COUNT(*) FROM char_missions WHERE charId={p.CharId} AND missionId={c.Mission}"),"Partial elevator proof creates no selected receipt");
                Check.Equal(baselineXp,await context.Database.LongAsync($"SELECT exp FROM characters WHERE charId={p.CharId}"),"No mission XP on partial elevator proof");
                Check.Equal(baselineInfo,await context.Database.LongAsync($"SELECT cash FROM characters WHERE charId={p.CharId}"),"No mission information on partial elevator proof");
                Check.Equal(0,p.World.Problems.Count,"Parser remains healthy after measured exit");
                proof.Add(new{Step=step,BeforeExitRawObjects=rawSet,RawSites=rawSites,Measured=measured,ExitCursor=exitCursor,AfterExit=afterExit,NativeHoverProven=false,FullMissionCompletionProven=false});
                if(verifyNpcInterior){p=await MissionNpcInteriorContinuation(context,server,p,next=>p=next,Saved,Ride,proof,baselineXp,baselineInfo,offer);npcComplete=true;}
            }
            step="complete";
        }
        catch(Exception ex){failure=ex;throw;}
        finally
        {
            Exception? packetFailure=null;
            try{RetainPackets(coldServer==null?"original":"cold");}catch(Exception packetError){packetFailure=packetError;proof.Add(new{PacketRetentionError=packetError.ToString()});}
            try
            {
                string stem=Path.Combine(Path.GetTempPath(),"mxo-"+c.Name+"-"+context.Database.Name);string dll=server.SourceAssembly;
                await File.WriteAllTextAsync(stem+".json",JsonSerializer.Serialize(new{Passed=failure==null&&packetFailure==null,Step=step,Failure=(failure??packetFailure)?.ToString(),Case=c,Proof=proof,Database=context.Database.Name,server.ProcessId,SourceAssembly=dll,
                    SourceConfiguration=new DirectoryInfo(Path.GetDirectoryName(dll)!).Parent!.Name,SourceSha256=Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(dll))),SourceMtimeUtc=File.GetLastWriteTimeUtc(dll).ToString("O"),
                    PacketLogs=packetLogs,Rpc=p.World.RpcSnapshot().Select(r=>r.Hex).ToArray(),Views=p.World.ViewSnapshot().Select(Convert.ToHexString).ToArray(),Problems=p.World.Problems.ToArray(),Debug=server.DebugLog(),Output=server.FullOutput(),
                    FinalPayload=await context.Database.ScalarAsync($"SELECT payload FROM char_active_missions WHERE charId={p.CharId}"),NativeWalkingProven=false,NativePickingProven=false,FullMissionCompletionProven=npcComplete&&failure==null&&packetFailure==null,
                    Aids="Existing QA movement; Merv Fortuna uses disclosed weaken1 plus ordinary protocol attack. No selected progress/item/reward injection; no source override or retries."},new JsonSerializerOptions{WriteIndented=true}));
                Console.WriteLine("INTERIOR ADMISSION EVIDENCE "+stem+".json");
            }
            catch(Exception evidenceError){if(failure==null)throw;Console.Error.WriteLine("Admission evidence failed while retaining original error: "+evidenceError);}
            finally{p.Dispose();coldServer?.Dispose();}
            if(failure==null&&packetFailure!=null)throw packetFailure;
        }
    }
}
