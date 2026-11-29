using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint WhoFactionId = 9231, WhoCrewId = 9232;
    public const string WhoFactionName = "QAWhoFaction";
    public const string WhoCrewName = "QAWhoCrew";
    public const uint WhoFriendDiscipline = 426, WhoOtherDiscipline = 383;
    public const byte WhoFriendLevel = 37, WhoOtherLevel = 18;

    public static string WhoCommandSeedSql(string friendHandle, string otherHandle) => $"""
        DELETE FROM crew_members WHERE crew_id={WhoCrewId};
        DELETE FROM crews WHERE id={WhoCrewId};
        DELETE FROM factions WHERE id={WhoFactionId};
        INSERT INTO factions (id,name,master_player_handle,money) VALUES ({WhoFactionId},'{WhoFactionName}','{friendHandle}',0);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({WhoCrewId},'{WhoCrewName}','{friendHandle}',0,1,{WhoFactionId},1);
        UPDATE characters SET level={WhoFriendLevel},profession={WhoFriendDiscipline},crewId={WhoCrewId},factionId={WhoFactionId} WHERE handle='{friendHandle}';
        UPDATE characters SET level={WhoOtherLevel},profession={WhoOtherDiscipline},crewId=0,factionId=0 WHERE handle='{otherHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT {WhoCrewId},charId,1,0,NOW() FROM characters WHERE handle='{friendHandle}';
        """;

    public static byte[] BuildWhoRequest(string filter)
    {
        byte[] text = Encoding.Latin1.GetBytes(filter ?? string.Empty);
        var buf = new byte[6 + text.Length + 1];
        buf[0] = 0x81;
        buf[1] = 0x52;
        BitConverter.TryWriteBytes(buf.AsSpan(2, 2), (ushort)4);
        BitConverter.TryWriteBytes(buf.AsSpan(4, 2), (ushort)(text.Length + 1));
        text.CopyTo(buf.AsSpan(6));
        buf[^1] = 0;
        return buf;
    }

    public readonly record struct ParsedWhoReply(bool TooMany, IReadOnlyList<WhoEntry> Entries);

    public static ParsedWhoReply ParseWhoReply(byte[] rpc)
    {
        Check.That(rpc.Length >= 7 && rpc[0] == 0x81 && rpc[1] == 0x53, $"Expected 81 53 reply, got {rpc.Length} bytes");
        ushort arrOff = BitConverter.ToUInt16(rpc, 2);
        Check.Equal((ushort)5, arrOff, "81 53 Characters array offset is 5");
        bool tooMany = rpc[4] != 0;
        ushort count = BitConverter.ToUInt16(rpc, arrOff);
        var entries = new List<WhoEntry>(count);
        for (int i = 0; i < count; i++)
        {
            int entryPos = arrOff + 2 + i * 11;
            Check.That(entryPos + 11 <= rpc.Length, $"81 53 entry {i} within packet bounds");
            Check.Equal((byte)0, rpc[entryPos], $"81 53 entry {i} leading byte is 0");
            ushort nameOff = BitConverter.ToUInt16(rpc, entryPos + 1);
            ushort facOff = BitConverter.ToUInt16(rpc, entryPos + 3);
            uint disc = BitConverter.ToUInt32(rpc, entryPos + 5);
            byte lvl = rpc[entryPos + 9];
            bool onTeam = rpc[entryPos + 10] != 0;
            string handle = ReadWhoSizedString(rpc, entryPos + nameOff, $"entry[{i}].Handle");
            string faction = ReadWhoSizedString(rpc, entryPos + facOff, $"entry[{i}].Faction");
            entries.Add(new WhoEntry(handle, faction, disc, lvl, onTeam));
        }
        return new ParsedWhoReply(tooMany, entries);
    }

    private static string ReadWhoSizedString(byte[] rpc, int pos, string label)
    {
        Check.That(pos >= 7 && pos + 2 <= rpc.Length, $"{label} offset {pos} within 81 53");
        ushort len = BitConverter.ToUInt16(rpc, pos);
        Check.That(len >= 1 && pos + 2 + len <= rpc.Length, $"{label} length {len} within 81 53");
        Check.Equal((byte)0, rpc[pos + 2 + len - 1], $"{label} NUL-terminated");
        return Encoding.Latin1.GetString(rpc, pos + 2, len - 1);
    }

    private static async Task<byte[]> WaitForWhoReplyAsync(HeadlessPlayer player, string description)
    {
        var rpc = await player.WaitForRpcAsync(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x53, description);
        return rpc.Bytes;
    }

    public static async Task ProveWhoCommandAsync(HeadlessPlayer observer, string friendHandle, string otherHandle)
    {
        // 1. Empty /who returns all 3 online players with accurate relative offsets, faction, discipline, and level.
        observer.SendRpc(BuildWhoRequest(""));
        var all = ParseWhoReply(await WaitForWhoReplyAsync(observer, "81 53 all online"));
        Check.That(!all.TooMany, "TooMany is false for 3 players");
        Check.That(all.Entries.Count >= 3, $"Expected at least 3 players in /who, got {all.Entries.Count}");
        Check.That(all.Entries.Any(e => e.Handle == observer.Handle), "/who includes requesting player");

        var friend = all.Entries.Single(e => e.Handle == friendHandle);
        Check.Equal(WhoFactionName, friend.FactionName, "QAFriend faction in /who");
        Check.Equal(WhoFriendDiscipline, friend.Discipline, "QAFriend discipline in /who");
        Check.Equal(WhoFriendLevel, friend.Level, "QAFriend level in /who");
        Check.That(!friend.IsOnTeam, "QAFriend IsOnTeam is false");

        var other = all.Entries.Single(e => e.Handle == otherHandle);
        Check.Equal("", other.FactionName, "QAOther unaffiliated faction in /who");
        Check.Equal(WhoOtherDiscipline, other.Discipline, "QAOther discipline in /who");
        Check.Equal(WhoOtherLevel, other.Level, "QAOther level in /who");

        // 2. Case-insensitive handle substring filter matches only friend.
        string friendPrefix = friendHandle.Substring(0, Math.Min(4, friendHandle.Length)).ToLowerInvariant();
        if (friendHandle.Equals("QAFriend", StringComparison.OrdinalIgnoreCase)) friendPrefix = "qaf";
        observer.SendRpc(BuildWhoRequest(friendPrefix));
        var byHandle = ParseWhoReply(await WaitForWhoReplyAsync(observer, "81 53 handle filter"));
        Check.Equal(1, byHandle.Entries.Count, "/who handle filter returns single match");
        Check.Equal(friendHandle, byHandle.Entries[0].Handle, "/who handle filter handle");
        Check.Equal(WhoFactionName, byHandle.Entries[0].FactionName, "/who handle filter faction");

        // 3. Case-insensitive faction substring filter matches only friend.
        observer.SendRpc(BuildWhoRequest("whofaction"));
        var byFaction = ParseWhoReply(await WaitForWhoReplyAsync(observer, "81 53 faction filter"));
        Check.Equal(1, byFaction.Entries.Count, "/who whofaction returns single match");
        Check.Equal(friendHandle, byFaction.Entries[0].Handle, "/who whofaction handle");

        // 4. Unmatched filter returns retail 7-byte empty 81 53.
        observer.SendRpc(BuildWhoRequest("NoSuchWhoHandle"));
        byte[] emptyRaw = await WaitForWhoReplyAsync(observer, "81 53 unmatched");
        Check.That(emptyRaw.AsSpan().SequenceEqual(new byte[] { 0x81, 0x53, 0x05, 0x00, 0x00, 0x00, 0x00 }),
            "Unmatched /who returns exact retail 7-byte empty 81 53");

        // 5. Malformed 81 52 is ignored cleanly and does not break subsequent /who queries.
        observer.SendRpc("81 52 04 00 05 00 61 62");
        observer.SendRpc(BuildWhoRequest(otherHandle.ToLowerInvariant()));
        var afterMalformed = ParseWhoReply(await WaitForWhoReplyAsync(observer, "81 53 after malformed"));
        Check.Equal(1, afterMalformed.Entries.Count, "/who after malformed request still returns other");
        Check.Equal(otherHandle, afterMalformed.Entries[0].Handle, "/who after malformed request handle");
    }

    private static async Task WhoCommand(ScenarioContext context)
    {
        await context.Database.ExecuteAsync($"""
            DELETE FROM crew_members WHERE crew_id={WhoCrewId};
            DELETE FROM crews WHERE id={WhoCrewId};
            DELETE FROM factions WHERE id={WhoFactionId};
            INSERT INTO factions (id,name,master_player_handle,money) VALUES ({WhoFactionId},'{WhoFactionName}','QAFriend',0);
            INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES ({WhoCrewId},'{WhoCrewName}','QAFriend',0,1,{WhoFactionId},1);
            """);

        var observer = await context.AddPlayerAsync(new CharacterSeed("WhoViewer"));
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            Level = WhoFriendLevel,
            Profession = WhoFriendDiscipline,
            CrewId = (int)WhoCrewId,
            FactionId = (int)WhoFactionId
        });
        var other = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            Level = WhoOtherLevel,
            Profession = WhoOtherDiscipline,
            CrewId = 0,
            FactionId = 0
        });
        await observer.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await other.EnterWorldAsync();

        await ProveWhoCommandAsync(observer, friend.Handle, other.Handle);

        // Disconnecting QAOther removes it from subsequent /who queries.
        await QuitAsync(other);
        var deadline = DateTime.UtcNow.AddSeconds(5);
        bool absent = false;
        while (DateTime.UtcNow < deadline)
        {
            observer.SendRpc(BuildWhoRequest(other.Handle));
            var reply = ParseWhoReply(await WaitForWhoReplyAsync(observer, "81 53 after quit"));
            if (reply.Entries.Count == 0) { absent = true; break; }
            await Task.Delay(150);
        }
        Check.That(absent, "Disconnected player disappears from /who");
    }
}
