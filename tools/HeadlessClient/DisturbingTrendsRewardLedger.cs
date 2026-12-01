using System.Buffers.Binary;

namespace HeadlessClient;

public sealed record DisturbingTrendsLedgerOperation(string Step,string Kind,int RpcStart,int RpcEnd);
public sealed record DisturbingTrendsLedgerEvent(int RpcIndex,string Kind,long Amount,uint Total,uint Type,string? Operation,string Raw,
    int? NpcWindowIndex=null,int? AcceptanceIndex=null);
public sealed record DisturbingTrendsRewardLedgerResult(uint BaselineExperience,uint BaselineInformation,uint Experience,uint Information,
    long FightingExperience,long MissionExperience,long MissionInformation,long LootInformation,IReadOnlyList<DisturbingTrendsLedgerEvent> Events);

/// <summary>Fixture-only, independent received-record accounting. No runtime builders or DB-derived expected deltas.</summary>
public static class DisturbingTrendsRewardLedger
{
    public static bool ClaimedFromWindow(byte[] window,byte[] removal)
    {
        if(window.Length<18||window[0]!=0x81||window[1]!=0x19||window.Length!=18+8*BitConverter.ToUInt16(window,16)||
            removal.Length<14||removal[0]!=0x81||removal[1]!=0x20||removal[2]!=12||removal[3]!=0||
            removal.AsSpan(4,8).IndexOfAnyExcept((byte)0)>=0||removal.Length!=14+8*BitConverter.ToUInt16(removal,12))return false;
        var offered=Enumerable.Range(0,BitConverter.ToUInt16(window,16)).Select(i=>Convert.ToHexString(window.AsSpan(18+i*8,8))).ToList();
        var claimed=Enumerable.Range(0,BitConverter.ToUInt16(removal,12)).Select(i=>Convert.ToHexString(removal.AsSpan(14+i*8,8))).ToList();
        foreach(string id in claimed)if(!offered.Remove(id))return false;
        return !offered.Any(id=>Convert.FromHexString(id)[3]==8);
    }
    public static bool HasCompleteMissionAwards(IReadOnlyList<byte[]> records,int expected)
    {
        if(expected<=0)throw new ArgumentOutOfRangeException(nameof(expected));
        // >= lets duplicates/extras reach the strict decoder and be refused,
        // rather than turning them into a misleading packet-arrival timeout.
        return new byte[]{0xe6,0xe5,0xe4}.All(op=>records.Count(b=>b.Length==10&&b[0]==0x80&&b[1]==op&&
            BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(6,4))==2)>=expected);
    }
    public static bool HasNoCompletionReplay(IReadOnlyList<byte[]> records)=>
        !records.Any(b=>b.Length>=2&&b[0]==0x80&&b[1]==0xa2);

    public static (uint Experience,uint Information) ReadBaseline(IReadOnlyList<byte[]> records)
    {
        int xp=Enumerable.Range(0,records.Count).FirstOrDefault(i=>records[i].Length>=2&&records[i][0]==0x80&&records[i][1]==0xe5,-1);
        int cash=Enumerable.Range(0,records.Count).FirstOrDefault(i=>records[i].Length>=2&&records[i][0]==0x80&&records[i][1]==0xe4,-1);
        if(xp<0||cash<0||records.Take(Math.Max(xp,cash)).Any(b=>b.Length>=2&&
            ((b[0]==0x80&&(b[1]==0xe6||b[1]==0xa2))||(b[0]==0x81&&b[1]==0x19))))
            throw new InvalidDataException("Prima earned ledger: baseline must precede earned events");
        uint Read(byte opcode)
        {
            var b=records.FirstOrDefault(r=>r.Length>=2&&r[0]==0x80&&r[1]==opcode);
            if(b==null||b.Length!=10||BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(6,4))!=0)
                throw new InvalidDataException("Prima earned ledger: missing/malformed initial total");
            return BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(2,4));
        }
        return(Read(0xe5),Read(0xe4));
    }
    public static DisturbingTrendsRewardLedgerResult Reconcile(IReadOnlyList<byte[]> records,IReadOnlyList<DisturbingTrendsLedgerOperation> operations,
        uint baselineExperience,uint baselineInformation,IReadOnlyList<uint> missionExperience,IReadOnlyList<uint> missionInformation,IReadOnlySet<int>? restoredBaselines=null)
    {
        void Require(bool condition,string message){if(!condition)throw new InvalidDataException("Prima earned ledger: "+message);}
        bool Op(byte[] b,byte a,byte c)=>b.Length>=2&&b[0]==a&&b[1]==c;
        uint U32(byte[] b,int offset)=>BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(offset,4));
        Require(missionExperience.Count>0&&missionExperience.Count==missionInformation.Count,"literal mission arrays/counts");
        if(restoredBaselines!=null)foreach(int index in restoredBaselines)
            Require(index>=0&&index<records.Count&&records[index].Length==10&&records[index][0]==0x80&&
                (records[index][1]==0xe5||records[index][1]==0xe4)&&U32(records[index],6)==0,"restored boundary must name an exact type0 wallet baseline");
        var baseline=ReadBaseline(records);
        Require(baseline.Experience==baselineExperience&&baseline.Information==baselineInformation,"wire and pre-accept baseline mismatch");
        foreach(var o in operations)Require(o.RpcStart>=0&&o.RpcEnd>=o.RpcStart&&o.RpcEnd<=records.Count,"operation cursor bounds");
        var ordered=operations.OrderBy(o=>o.RpcStart).ToArray();
        for(int i=1;i<ordered.Length;i++)Require(ordered[i-1].RpcEnd<=ordered[i].RpcStart,"overlapping operation cursors");
        DisturbingTrendsLedgerOperation? At(int index)=>ordered.SingleOrDefault(o=>o.RpcStart<=index&&index<o.RpcEnd);
        var events=new List<DisturbingTrendsLedgerEvent>();
        var consumedWindows=new HashSet<int>();var consumedAcceptances=new HashSet<int>();
        bool xpStarted=false,infoStarted=false;uint xp=0,info=0;uint? pending=null;uint pendingType=0;long? lootDelta=null,missionDelta=null;
        int missionGains=0,missionCash=0,summaries=0;long fighting=0,missionXp=0,missionInfo=0,lootInfo=0;
        for(int i=0;i<records.Count;i++)
        {
            byte[] b=records[i];var operation=At(i);string? kind=null;long amount=0;uint total=0,type=0;
            int? npcWindowIndex=null,acceptanceIndex=null;
            if(Op(b,0x80,0xe6))
            {
                Require(b.Length==10,"80e6 length");uint gain=U32(b,2);type=U32(b,6);
                Require(xpStarted&&pending==null&&gain>0&&(type==1||type==2),"unexpected/missing/duplicate XP gain or type");
                if(type==1)
                {
                    Require(operation?.Kind is "Defeat" or "DefeatAll","fighting gain outside actual combat operation");
                    fighting+=gain;
                }
                else
                {
                    Require(missionGains<missionExperience.Count&&gain==missionExperience[missionGains],"ordered literal mission XP gain");
                    missionGains++;missionXp+=gain;
                }
                pending=gain;pendingType=type;kind="XP gain";amount=gain;total=xp;
            }
            else if(Op(b,0x80,0xe5))
            {
                Require(b.Length==10,"80e5 length");total=U32(b,2);type=U32(b,6);
                if(!xpStarted)
                {
                    Require(type==0&&pending==null&&total==baselineExperience,"initial wire XP differs from pre-accept baseline");
                    xpStarted=true;kind="XP baseline";
                }
                else if(type==0&&restoredBaselines?.Contains(i)==true)
                {Require(pending==null&&total==xp,"restored XP baseline differs from earned ledger");kind="Restored XP baseline";}
                else
                {
                    Require(pending.HasValue&&type==pendingType&&(long)xp+pending.Value==total,"XP total lacks exactly matching gain/type/arithmetic");
                    amount=pending!.Value;pending=null;kind="XP total";
                }
                xp=total;
            }
            else if(Op(b,0x80,0xe4))
            {
                Require(b.Length==10,"80e4 length");total=U32(b,2);type=U32(b,6);
                if(!infoStarted)
                {
                    Require(type==0&&total==baselineInformation,"initial wire cash differs from pre-accept baseline");
                    infoStarted=true;kind="Cash baseline";
                }
                else if(type==0&&restoredBaselines?.Contains(i)==true)
                {Require(total==info,"restored cash baseline differs from earned ledger");kind="Restored cash baseline";}
                else
                {
                    amount=(long)total-info;
                    // 80e4 is an absolute balance, not a credit. NpcLoot sends it
                    // even for a zero-cash current corpse claim. Such a refresh
                    // still needs the same window/unique acceptance proof below.
                    Require(amount>=0,"unexplained spend cash total");
                    if(type==2)
                    {
                        Require(amount>0&&missionCash<missionInformation.Count&&missionCash<missionGains&&amount==missionInformation[missionCash],"ordered literal mission cash credit");
                        Require(amount==missionDelta,"80 e7 from-completing-a-mission delta equals the mission cash credit");missionDelta=null;
                        missionCash++;missionInfo+=amount;kind="Mission cash";
                    }
                    else
                    {
                        // Corpse Take All: 80 e4 source 0x17 ("from searching a body"), after its 80 e7 when Info was credited.
                        Require(type==hds.ServerPackets.InfoReasonSearchBody&&operation?.Kind=="Loot","nonmission cash outside current Loot operation");
                        Require(amount==(lootDelta??0),"80 e7 from-searching-a-body delta equals the credited corpse Info");lootDelta=null;
                        int windowIndex=Enumerable.Range(operation!.RpcStart,i-operation.RpcStart).LastOrDefault(n=>Op(records[n],0x81,0x19),-1);
                        var window=windowIndex<0?null:records[windowIndex];
                        Require(window!=null&&window.Length>=18&&window.AsSpan(2,6).SequenceEqual(new byte[]{0,0,0,0,0x10,0})&&window.AsSpan(12,4).SequenceEqual(new byte[4])&&window.Length==18+8*BitConverter.ToUInt16(window,16),"missing/malformed current NPC loot window");
                        Require(U32(window!,8)==amount,"cash credit differs from actual NPC window amount");
                        Require(!consumedWindows.Contains(windowIndex),"NPC loot window already credited");
                        int nextWindow=Enumerable.Range(i+1,operation.RpcEnd-i-1).FirstOrDefault(n=>Op(records[n],0x81,0x19),operation.RpcEnd);
                        var accepted=Enumerable.Range(i+1,nextWindow-i-1).Where(n=>Op(records[n],0x81,0x20)).ToArray();
                        Require(accepted.Length==1&&ClaimedFromWindow(window!,records[accepted[0]]),
                            "one current acceptance required before next window/end");
                        Require(consumedAcceptances.Add(accepted[0]),"NPC loot acceptance already consumed");
                        consumedWindows.Add(windowIndex);npcWindowIndex=windowIndex;acceptanceIndex=accepted[0];
                        lootInfo+=amount;kind=amount==0?"NPC zero-cash balance refresh":"NPC loot cash";
                    }
                }
                info=total;
            }
            else if(Op(b,0x80,0xe7))
            {
                Require(b.Length==14,"80e7 length");
                if(U32(b,10)==hds.MissionRuntime.MissionRewardInfoReason)
                {
                    // Mission completion: 80 e7 +Info source 2 ("from completing a mission") before its 80 e4.
                    Require(missionDelta==null&&BitConverter.ToInt64(b,2)>0,"one positive mission cash delta before its total");
                    missionDelta=BitConverter.ToInt64(b,2);amount=missionDelta.Value;kind="Mission cash delta";
                }
                else
                {
                    Require(U32(b,10)==hds.ServerPackets.InfoReasonSearchBody&&operation?.Kind=="Loot"&&lootDelta==null,"only a corpse Take All's from-searching-a-body cash delta");
                    lootDelta=BitConverter.ToInt64(b,2);amount=lootDelta.Value;kind="NPC loot cash delta";
                }
            }
            else if(Op(b,0x80,0xa2))
            {
                Require(b.Length==26&&b[2]==0&&summaries<missionExperience.Count,"success summary length/status/count");
                Require(U32(b,15)==missionExperience[summaries]&&U32(b,11)==missionInformation[summaries],"independent literal mission summary amounts/order");
                // The current server queues the summary before its gain/total
                // records. Compare ordered families at completion, not by an
                // invented summary-after-wallet ordering.
                summaries++;kind="Mission summary";
            }
            if(kind!=null)events.Add(new(i,kind,amount,total,type,operation?.Step,Convert.ToHexString(b),npcWindowIndex,acceptanceIndex));
        }
        Require(xpStarted&&infoStarted&&pending==null,"missing baseline/dangling XP gain");
        Require(summaries==missionExperience.Count&&missionGains==summaries&&missionCash==summaries,"incomplete mission award ledger");
        Require((long)baselineExperience+fighting+missionXp==xp&&(long)baselineInformation+lootInfo+missionInfo==info,"final wire totals do not equal earned events");
        return new(baselineExperience,baselineInformation,xp,info,fighting,missionXp,missionInfo,lootInfo,events);
    }
}
