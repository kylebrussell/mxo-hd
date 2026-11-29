using System;
using System.Threading;
namespace hds
{
    // Candidate presentation policy: transport receipt/current client interest, NOT room-ready proof.
    internal static class MissionProxyIntroduction
    {
        internal readonly struct OwnerSnapshot
        {
            internal readonly WorldClient Client; internal readonly ClientData Data;
            internal readonly PlayerCharacter Player; internal readonly MessageQueue Queue;
            internal readonly int World,Life; internal readonly uint Character,District; internal readonly long Epoch;
            internal bool IsValid => Client != null;
            internal OwnerSnapshot(WorldClient c){Client=c;Data=c.playerData;Player=c.playerInstance;Queue=c.messageQueue;
                World=Data.worldGeneration;Life=Data.lifeGeneration;Character=Data.getCharID();District=Data.getDistrictId();Epoch=c.TransportFence.Capture();}
            internal bool Current()=>Client!=null&&Client.Alive&&ReferenceEquals(Client.playerData,Data)&&ReferenceEquals(Client.playerInstance,Player)&&
                ReferenceEquals(Client.messageQueue,Queue)&&Character!=0&&Data.getCharID()==Character&&Data.getDistrictId()==District&&
                Data.worldGeneration==World&&Data.lifeGeneration==Life&&Data.getOnWorld()&&!Data.isDead&&!Data.duelDeath&&
                !Data.worldChangePending&&!Data.waitForRPCShutDown&&Client.TransportFence.Capture()==Epoch;
        }
        internal sealed class Observation
        {
            internal OwnerSnapshot Owner;internal NavPoint Position;internal ObjectMessageReceipt Receipt;
            internal bool Current()=>Owner.Current()&&(Receipt==null||Receipt.Received);
        }
        internal sealed class Holder
        {
            internal readonly object Sync=new object();
            internal Observation Arrival,PendingArrival;
            internal bool HasPosition;
            internal OwnerSnapshot PositionOwner;
            internal NavPoint PositionPoint;
        }
        [ThreadStatic] private static OwnerSnapshot incoming;
        internal readonly struct IncomingScope:IDisposable
        {
            private readonly OwnerSnapshot previous;
            internal IncomingScope(WorldClient c,bool accepted){previous=incoming;incoming=accepted?new OwnerSnapshot(c):default;}
            public void Dispose(){incoming=previous;}
        }
        internal static IncomingScope Incoming(WorldClient c,bool accepted)=>new IncomingScope(c,accepted);
        private static Holder GetOrCreateHolder(WorldClient c) =>
            LazyInitializer.EnsureInitialized(ref c.MissionProxyHolder);
        internal static void AcceptedPosition(WorldClient c,double x,double y,double z)
        {
            OwnerSnapshot owner=incoming;if(!owner.IsValid||!ReferenceEquals(owner.Client,c)||!owner.Current()||
                !NavMesh.Locate((ushort)owner.District,x,y,z,out _))return;
            Holder holder=GetOrCreateHolder(c);
            lock(holder.Sync)
            {
                holder.HasPosition=true;
                holder.PositionOwner=owner;
                holder.PositionPoint=new NavPoint {x=x,y=y,z=z};
            }
        }
        // Explicit ordinary arrival producer; no global packet-shape detection or byte[] identity registry.
        internal static void Arrival(WorldClient c,double x,double y,double z,SequencedMessage reliablePrerequisite=null)
        {
            var owner=new OwnerSnapshot(c);var receipt=new ObjectMessageReceipt();
            var value=new Observation {Owner=owner,Position=new NavPoint {x=(float)x,y=(float)y,z=(float)z},Receipt=receipt};
            Holder holder=GetOrCreateHolder(c);Observation old;
            // Do not replace prior interest evidence until this committed message is received.
            // A rolled-back batch cancels only this pending receipt, preserving the prior observation.
            lock(holder.Sync)
            {
                if(holder.PendingArrival?.Receipt.Received==true)holder.Arrival=holder.PendingArrival;
                old=holder.PendingArrival;holder.PendingArrival=value;
                if(ReferenceEquals(old,holder.Arrival))old=null;
            }
            old?.Receipt?.Cancel();
            byte[] teleport = PacketsUtils.createTeleportPacket(c,(float)x,(float)y,(float)z);
            if(reliablePrerequisite!=null)
                c.messageQueue.AddReliableObject(teleport,owner.World,owner.Epoch,reliablePrerequisite,receipt);
            else
                c.messageQueue.AddTrackedObject(teleport,receipt);
        }
        internal static bool Deferred(MissionObjectState state)=>state?.OpenFloor!=null&&
            state.OpenFloor.SourceGoid!=state.OpenFloor.ConcreteGoid&&MissionSites.Goid(state.spot)!=state.goid;
        internal static bool Ready(WorldClient c,MissionProgress progress,MissionObjectState state)
        {
            if(!Deferred(state)||progress==null||progress.failed||progress.restoreRefusal!=null||
                !ReferenceEquals(c.playerData.missionProgress,progress)||!ReferenceEquals(c.playerData.activeMission,progress.mission)||
                c.playerData.getDistrictId()!=progress.mission.district||state.OpenFloor.World!=c.playerData.getDistrictId()||
                progress.site==null||!progress.objects.TryGetValue(state.def.id,out var current)||!ReferenceEquals(current,state)||
                state.OpenFloor.Mission!=progress.mission.id||state.OpenFloor.Phase!=progress.phaseIndex||
                state.entity!=MissionStaging.EntityBase+(ulong)c.playerData.missionInstanceCounter*1000UL+(ulong)(progress.phaseIndex*50+state.def.id)||
                c.viewMan.FindViewForEntity(state.entity)!=null||!MissionOutput.Buffered(c.messageQueue))return false;
            Holder holder=Volatile.Read(ref c.MissionProxyHolder);
            if(holder==null)return false;
            Observation arrival;
            bool hasPosition;
            OwnerSnapshot positionOwner;
            NavPoint positionPoint;
            lock(holder.Sync)
            {
                if(holder.PendingArrival?.Receipt.Received==true)
                {holder.Arrival=holder.PendingArrival;holder.PendingArrival=null;}
                arrival=holder.Arrival;
                hasPosition=holder.HasPosition;
                positionOwner=holder.PositionOwner;
                positionPoint=holder.PositionPoint;
            }
            var site=progress.site;
            var elevator=progress.ElevatorFor(site);
            double x=0,y=0,z=0;NumericalUtils.LtVector3dToDoubles(c.playerInstance.Position.getValue(),ref x,ref y,ref z);
            if(!MissionInteriorSites.Contains(site,new NavPoint {x=x,y=y,z=z},elevator))return false;
            OwnerSnapshot selectedOwner = default;
            if(arrival!=null&&arrival.Current()&&MissionInteriorSites.Contains(site,arrival.Position,elevator))
                selectedOwner=arrival.Owner;
            else if(hasPosition&&positionOwner.Current()&&MissionInteriorSites.Contains(site,positionPoint,elevator))
                selectedOwner=positionOwner;
            return selectedOwner.IsValid&&selectedOwner.Current()&&ReferenceEquals(progress.site,site)&&
                ReferenceEquals(progress.ElevatorFor(site),elevator)&&
                MissionOutput.BindCurrent(c.messageQueue,c.TransportFence,selectedOwner.Epoch,selectedOwner.World);
        }
    }
}
