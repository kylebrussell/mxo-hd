using System;
using System.Collections.Generic;
using System.Linq;
using hds.shared;

namespace hds
{
    /// <summary>Upgrade-buffer accounting, as the client's scripts and client.dll do it.</summary>
    public static class AbilityBuffBuffer
    {
        /// <summary>
        /// Native getBuffBufferMax (client.dll 625c67e0): the character's level byte shifted left 2 (4 x level), plus
        /// stat 162 (MaxBuffBuffer) as base and modifiers; only a character with no level component gets the flat 100
        /// (625c68bf). Retail's 80 c1 MaxVal agrees: AfterWhoruNeo 200 at level 50 (July 29) and 276 at level 69
        /// (July 31), and every level-99 capture 396. Stat 162's bonus keeps its own 4 x level cap (BuffBonusCapScale).
        /// </summary>
        public static int Maximum(WorldClient client) => Math.Max(0,4 * client.playerInstance.Level.getValue()[0] + AbilityStats.Player(client,162));
        public static int Size(ushort id) => AbilityHostile.IsBuff(id) ? Math.Max(0,(int)(AbilityCatalog.Find(id)?.Number("Ability/BufferSize") ?? 0)) : 0;
        private static HashSet<ushort> Parents(WorldClient client)
        {
            var ids=new HashSet<ushort>();
            lock(client.playerData.activeBuffs) ids.UnionWith(client.playerData.activeBuffs.Keys);
            ids.UnionWith(AbilityAuras.Active(client));
            ids.UnionWith(TimedEffects.ForPlayer(client).Effects.Snapshot().Select(m=>m.Parent).Where(AbilityHostile.IsBuff));
            var stealth=Stealth.Current(client); if(stealth!=null) ids.Add(stealth.Def.Ability);
            return ids;
        }
        public static int Used(WorldClient client) => Parents(client).Sum(Size);
        private static bool Reserves(ushort parent) => AbilityCatalog.Find(parent)?.Modifiers.Any(
            d=>d.Text("StatModInitFunc")=="BufferOverflowInit") == true;
        /// <summary>Whether a timed effect of this parent occupies or reserves buffer, so its start or end moves the meter.</summary>
        internal static bool Affects(ushort parent) => Size(parent) > 0 || Reserves(parent);
        public static int Reserved(WorldClient client)
        {
            int amount=TimedEffects.ForPlayer(client).Effects.Snapshot()
                .Where(m=>m.Expires>TimeUtils.GetSimTimeSeconds() && Reserves(m.Parent)).Sum(m=>Math.Max(0,m.Value));
            // BufferOverflowUpdate removes its own reservation, then adds min(Value, max-current).
            // Recompute on every query, which also implements BufferOverflowEvent after buff changes.
            return Math.Min(amount,Math.Max(0,Maximum(client)-Used(client)));
        }
        /// <summary>
        /// The stock lines for a program the recipient's full buffer refuses: on yourself "Your buffer is full and cannot
        /// accept any more programs."; from someone else, the caster reads "%3s's buffer is full ..." and the recipient
        /// "Your buffer is full and cannot accept %2s's program." The caller flushes the caster.
        /// </summary>
        public static void TellFull(WorldClient caster, WorldClient recipient, ushort id)
        {
            if (caster?.messageQueue == null || recipient?.messageQueue == null) return;
            string casterName = TimedEffects.PlayerName(caster), recipientName = TimedEffects.PlayerName(recipient);
            if (ReferenceEquals(caster, recipient))
            {
                caster.messageQueue.addRpcMessage(AbilityMessages.AboutAbility(AbilityMessages.BufferFullSelf, true, id, casterName, casterName));
                return;
            }
            caster.messageQueue.addRpcMessage(AbilityMessages.AboutAbility(AbilityMessages.BufferFullCaster, true, id, casterName, recipientName));
            recipient.messageQueue.addRpcMessage(AbilityMessages.AboutAbility(AbilityMessages.BufferFullTarget, false, id, casterName, recipientName));
            recipient.FlushQueue();
        }

        public static bool CanApply(WorldClient client, ushort id, AbilityBuffs.Buff definition=null)
        {
            int cost=Size(id); if(cost==0) return true;
            var ids=Parents(client);
            var replacing=new HashSet<ushort>{id};
            if(definition?.Family>0)
                lock(client.playerData.activeBuffs)
                    foreach(var active in client.playerData.activeBuffs.Values)
                        if((active.Definition?.Family ?? 0)==definition.Family) replacing.Add(active.AbilityId);
            if(AbilityCatalog.Find(id)?.Number("Ability/AbilityIsExclusive")==1 && Stealth.Current(client) is Stealth.State state)
                replacing.Add(state.Def.Ability);
            double stacking=AbilityCatalog.Find(id)?.Number("Ability/StackingType")??0;
            if(stacking>0) replacing.UnionWith(ids.Where(other=>AbilityCatalog.Find(other)?.Number("Ability/StackingType")==stacking));
            int credit=ids.Where(replacing.Contains).Sum(Size);
            return cost <= Math.Max(0,Maximum(client)-Used(client)-Reserved(client))+credit;
        }

        /// <summary>
        /// The toolbar's upgrade-buffer meter. client.dll's 80 c1 class (ctor 6213bda0, printer 62151f00 "CurVal:"
        /// "MaxVal:") is dispatched at 6217a097 to 621d05b0, which stores CurVal on the local character (+0x17c) and
        /// hands both to the toolbar (window 0x24, 62104200): the Toolbar_Buffer bar's maximum and value, with
        /// ID_BUFFER's tooltip. Nothing else fills that bar. Retail sent it with the first world-entry records and on
        /// every buffer change: AfterWhoruNeo's Evade Combat (BufferSize 1) 0/200 -> 1/200 -> 0/200, Upgrade Attacks
        /// (22) 22/200; entilsar's Hyper Speed (25) plus Energized Attacks (8) 33/396. CurVal includes Buffer
        /// Overflow's reservation, which tempmods.BufferOverflowUpdate adds to the buff buffer.
        /// </summary>
        public const ushort MeterOpcode = 0x80c1;

        public static byte[] BuildMeter(int current, int maximum)
        {
            PacketContent pak = new PacketContent();
            pak.AddHexBytes("80c1");
            pak.AddUint16((ushort)Math.Clamp(current, 0, ushort.MaxValue), 1);
            pak.AddUint16((ushort)Math.Clamp(maximum, 0, ushort.MaxValue), 1);
            return pak.ReturnFinalPacket();
        }

        public static (int Current, int Maximum) MeterValues(WorldClient client) =>
            (Used(client) + Reserved(client), Maximum(client));

        public sealed class Meter
        {
            internal readonly object Sync = new object();
            internal long Requested, Published;
            internal bool Sent;
            internal (int World, long Transport)? Stamp;
            internal int Current, Maximum;
        }

        /// <summary>
        /// Sends the meter when its values (or the presented world) changed since the last one sent. Callers are the
        /// buffer's changes: buffs, auras, stealth states and timed effects on or off, and passive refreshes (world
        /// entry, level, loadout). Values are computed outside the meter's own lock so no caller's lock order changes;
        /// a later request that already published wins over an earlier one finishing late.
        /// </summary>
        public static void Publish(WorldClient client)
        {
            var owner = client?.playerData;
            if (owner == null || client.messageQueue == null) return;
            if (!AbilityPassives.CanPublish(client, out var stamp)) return;
            var meter = owner.bufferMeter;
            long request = System.Threading.Interlocked.Increment(ref meter.Requested);
            var (current, maximum) = MeterValues(client);
            lock (meter.Sync)
            {
                if (request < meter.Published) return;
                meter.Published = request;
                if (meter.Sent && Nullable.Equals(meter.Stamp, stamp) && meter.Current == current && meter.Maximum == maximum) return;
                meter.Sent = true; meter.Stamp = stamp; meter.Current = current; meter.Maximum = maximum;
                byte[] packet = BuildMeter(current, maximum);
                if (stamp is { } expected) client.messageQueue.AddWorldBoundRpc(packet, expected.World, expected.Transport);
                else client.messageQueue.addRpcMessage(packet);
            }
            Output.WriteDebugLog($"[BUFFER] char={owner.getCharID()} meter {current}/{maximum}");
        }
    }
}
