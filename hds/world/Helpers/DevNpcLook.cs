using System;
using System.Globalization;
using System.Linq;
using hds.shared;

namespace hds
{
    /// <summary>
    /// Dev command ?npclook &lt;rsi hex&gt; [weapon=&lt;goid&gt;] [name] (MXO_DEV_COMMANDS=1): a passive hostile NPC wearing that
    /// look, optionally holding that weapon (EquippedItemID, as mission NPCs with a weapon carry it), two metres in front of
    /// the player, wherever the player stands (a mission floor included), so native QA can compare how the stock client
    /// draws and targets a look and weapon in a given place. Not a mission actor; it never aggroes and is never saved.
    /// </summary>
    public static class DevNpcLook
    {
        public const double Offset = 200; // 2 m

        public static bool Handle(WorldClient client, string[] commands)
        {
            if (client?.playerData == null) return false;
            if (Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS") != "1")
            {
                Reply(client, "?npclook is a dev command (start the server with MXO_DEV_COMMANDS=1).");
                return false;
            }
            if (commands == null || commands.Length < 2 || !TryParseLook(commands[1], out string rsi))
            {
                Reply(client, "Usage: ?npclook <8 hex digit rsi, e.g. 8f080058> [weapon=<goid>] [name]");
                return false;
            }
            int nameStart = 2;
            uint weapon = 0;
            if (commands.Length > 2 && commands[2].StartsWith("weapon=", StringComparison.OrdinalIgnoreCase))
            {
                if (!TryParseWeapon(commands[2].Substring(7), out weapon))
                {
                    Reply(client, "?npclook refused: weapon=<goid> must be a gun goid from weapons.csv (e.g. 2568, 39523).");
                    return false;
                }
                nameStart = 3;
            }

            double x = 0, y = 0, z = 0;
            NumericalUtils.LtVector3dToDoubles(client.playerInstance.Position.getValue(), ref x, ref y, ref z);
            string name = commands.Length > nameStart ? string.Join(" ", commands.Skip(nameStart)) : "Look " + rsi;
            Mob mob = Create(rsi, name, (ushort)client.playerData.getDistrictId(), client.playerData.getDistrict(), x, y, z + Offset, weapon);
            lock (WorldServer.mobs.SyncRoot) WorldServer.mobs.Add(mob);
            lock (WorldServer.gameServerEntities.SyncRoot) WorldServer.gameServerEntities.Add(mob);
            Output.WriteDebugLog($"[DEV] ?npclook {rsi} weapon={weapon} '{name}' at {x:0.##},{y:0.##},{z + Offset:0.##} for char {client.playerData.getCharID()}");
            Reply(client, weapon == 0 ? $"Spawned '{name}' ({rsi}) 2 m north of you." : $"Spawned '{name}' ({rsi}, weapon {weapon}) 2 m north of you.");
            return true;
        }

        internal static bool TryParseLook(string value, out string rsi)
        {
            rsi = (value ?? "").Trim().ToLowerInvariant();
            return rsi.Length == 8 && rsi.All(Uri.IsHexDigit);
        }

        internal static bool TryParseWeapon(string value, out uint weapon) =>
            uint.TryParse(value, out weapon) && weapon != 0 && RangedWeapons.IsGun(weapon);

        internal static Mob Create(string rsi, string name, ushort district, string districtName, double x, double y, double z, uint weapon = 0)
        {
            var mob = new Mob();
            mob.setEntityId(WorldServer.NextEntityId());
            mob.setDistrict(district);
            mob.setDistrictName(districtName);
            mob.setName(name.Length > 31 ? name.Substring(0, 31) : name);
            mob.setLevel(50);
            mob.setHealthM(30000);
            mob.setHealthC(30000);
            mob.setRsiHex(rsi);
            mob.setXPos(x); mob.setYPos(y); mob.setZPos(z);
            mob.xBase = x; mob.yBase = y; mob.zBase = z;
            mob.setRotation(0);
            mob.setIsDead(false);
            mob.setIsLootable(false);
            mob.aggroKind = MobAggroKind.Passive;
            mob.setWeapon(weapon);
            return mob;
        }

        private static void Reply(WorldClient client, string text)
        {
            new ServerPackets().sendSystemChatMessage(client, text, "BROADCAST");
            client.FlushQueue();
        }
    }
}
