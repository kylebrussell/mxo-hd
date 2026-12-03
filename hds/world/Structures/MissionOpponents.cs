using hds.world.Structures;

namespace hds
{
    /// <summary>
    /// Who may fight a mission's hostile NPC: only the players its MissionKey belongs to, the mission's holder and the
    /// teammates its HUD is shown to (both get the own-view key, MissionTeamHud). client.dll's opponent test
    /// (0x625ed830; keys compared without the phase byte at 0x625ed8eb) refuses everyone else's attack on a keyed NPC,
    /// and retail's serverrules.MissionTeamCheck (rule 20000) rejected any sentence from a subject whose mission did not
    /// own the direct object. The server applies the same rule to attack requests and to the NPC's own aggro, so a
    /// passer-by is neither able to attack another player's mission hostiles nor attacked by them.
    /// </summary>
    internal static class MissionOpponents
    {
        internal static bool Allows(WorldClient client, Mob mob)
        {
            if (mob == null || mob.missionInstance == 0 || mob.isFriendly || mob.pet != null || mob.hostileMissionKey) return true;
            ClientData data = client?.playerData;
            if (data == null) return false;
            lock (data.missionMobs)
            {
                if (data.missionMobs.Contains(mob)) return true;
            }
            return MissionTeamProgress.Holder(client, mob) != null;
        }
    }
}
