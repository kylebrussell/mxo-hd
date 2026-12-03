using System;
using System.Threading;
using hds.shared;

namespace hds
{
    /// <summary>
    /// The last position/RSI write for one world session: a confirmed quit (80 fe 00), the idle reap of a dropped
    /// connection, or a server shutdown. Without it the newest movement only reached the database on the next 20 s
    /// TimersThread autosave, which a quit, a crash of that thread or a stop of the process could miss.
    /// Each session saves at most once successfully; a failed save leaves the next path free to retry.
    /// </summary>
    internal static class FinalSave
    {
        internal static bool Save(WorldClient client, string reason, Action<WorldClient> save = null)
        {
            if (!TeleportHandler.ShouldSaveOnQuit(client)) return false;
            if (Volatile.Read(ref client.finalSaveDone) != 0) return true;
            try
            {
                if (save != null) save(client);
                else Store.dbManager?.WorldDbHandler?.SavePlayer(client);
                client.playerData.lastSaveTime = TimeUtils.getUnixTimeUint32();
                Volatile.Write(ref client.finalSaveDone, 1);
                Output.WriteDebugLog("[SESSION] Final save (" + reason + ") for charId " + client.playerData.getCharID());
                return true;
            }
            catch (Exception ex)
            {
                Output.WriteLine("[SESSION] Final save (" + reason + ") failed for charId " +
                                 client.playerData.getCharID() + ": " + ex.Message);
                return false;
            }
        }
    }
}
