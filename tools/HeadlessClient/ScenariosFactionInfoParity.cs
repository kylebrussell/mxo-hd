using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint FactionParityMeroId = 9241, FactionParityLeadCrewId = 9242, FactionParityOffCrewId = 9243, FactionParityOnCrewId = 9244;
    public const string FactionParityMeroName = "QAMeroFaction";
    public const string FactionParityLeadCrew = "QAFactionLeadCrew";
    public const string FactionParityOffCrew = "QAOfflineCrew";
    public const string FactionParityOnCrew = "QAOnlineCrew";
    public const uint FactionParityMoney = 2500;

    public const uint FactionParityMachineId = 9245, FactionParityMachineCrewId = 9246;
    public const string FactionParityMachineName = "QAMachineFac";
    public const string FactionParityMachineCrew = "QAMachineCrew";

    public static string FactionInfoParitySeedSql(string leadHandle, string offlineCaptain, string onlineCaptain) => $"""
        DELETE FROM crew_members WHERE crew_id IN ({FactionParityLeadCrewId},{FactionParityOffCrewId},{FactionParityOnCrewId});
        DELETE FROM crews WHERE id IN ({FactionParityLeadCrewId},{FactionParityOffCrewId},{FactionParityOnCrewId});
        DELETE FROM factions WHERE id={FactionParityMeroId};
        INSERT INTO factions (id,name,master_player_handle,money) VALUES
            ({FactionParityMeroId},'{FactionParityMeroName}','{leadHandle}',{FactionParityMoney});
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
            ({FactionParityLeadCrewId},'{FactionParityLeadCrew}','{leadHandle}',0,3,{FactionParityMeroId},1),
            ({FactionParityOffCrewId},'{FactionParityOffCrew}','{offlineCaptain}',0,3,{FactionParityMeroId},2),
            ({FactionParityOnCrewId},'{FactionParityOnCrew}','{onlineCaptain}',0,3,{FactionParityMeroId},3);
        UPDATE characters SET alignment=3,crewId={FactionParityLeadCrewId},factionId={FactionParityMeroId},is_online=0 WHERE handle='{leadHandle}';
        UPDATE characters SET alignment=3,crewId={FactionParityOffCrewId},factionId={FactionParityMeroId},is_online=1 WHERE handle='{offlineCaptain}';
        UPDATE characters SET alignment=3,crewId={FactionParityOnCrewId},factionId={FactionParityMeroId},is_online=0 WHERE handle='{onlineCaptain}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT crewId,charId,1,0,NOW() FROM characters WHERE handle IN ('{leadHandle}','{offlineCaptain}','{onlineCaptain}');
        """;

    public readonly record struct ParsedFactionSummary(uint CharId, uint FactionId, byte Alignment, string Name, uint MasterCharId, uint Money);
    public readonly record struct ParsedFactionCrew(uint CrewId, string Name, uint MasterCharId, string MasterHandle, bool MasterOnline, byte Rank);

    public static bool TryParseFactionMode1(byte[] rpc, out ParsedFactionSummary summary)
    {
        summary = default;
        if (rpc == null || rpc.Length < 69 || rpc[0] != 0x7c || rpc[9] != 0x01 || rpc[12] != 0x01) return false;
        uint charId = BitConverter.ToUInt32(rpc, 1);
        uint facId = BitConverter.ToUInt32(rpc, 5);
        byte alignment = rpc[17];
        string name = Encoding.Latin1.GetString(rpc, 18, 43).Split('\0')[0];
        uint masterCharId = BitConverter.ToUInt32(rpc, 61);
        uint money = BitConverter.ToUInt32(rpc, 65);
        summary = new ParsedFactionSummary(charId, facId, alignment, name, masterCharId, money);
        return true;
    }

    public static bool TryParseFactionMode2(byte[] rpc, out IReadOnlyList<ParsedFactionCrew> crews)
    {
        crews = Array.Empty<ParsedFactionCrew>();
        if (rpc == null || rpc.Length < 17 || rpc[0] != 0x7c || rpc[9] != 0x02 || rpc[12] != 0x02) return false;
        ushort payloadLen = BitConverter.ToUInt16(rpc, 15);
        if (payloadLen % 81 != 0 || 17 + payloadLen > rpc.Length) return false;
        int count = payloadLen / 81;
        var list = new List<ParsedFactionCrew>(count);
        for (int i = 0; i < count; i++)
        {
            int o = 17 + i * 81;
            uint crewId = BitConverter.ToUInt32(rpc, o);
            string crewName = Encoding.Latin1.GetString(rpc, o + 4, 39).Split('\0')[0];
            uint masterId = BitConverter.ToUInt32(rpc, o + 43);
            string masterName = Encoding.Latin1.GetString(rpc, o + 47, 32).Split('\0')[0];
            bool online = rpc[o + 79] != 0;
            byte rank = rpc[o + 80];
            list.Add(new ParsedFactionCrew(crewId, crewName, masterId, masterName, online, rank));
        }
        crews = list;
        return true;
    }

    public static byte[] BuildFactionNameRequest(uint factionId)
    {
        var buf = new byte[6];
        buf[0] = 0x80;
        buf[1] = 0xf4;
        BitConverter.TryWriteBytes(buf.AsSpan(2, 4), factionId);
        return buf;
    }

    public static async Task ProveFactionInfoParityAsync(
        HeadlessPlayer viewer,
        string offlineCaptain,
        string onlineCaptain,
        uint? expectedMasterCharId = null,
        bool expectOnlineCaptain = true)
    {
        uint masterId = expectedMasterCharId ?? viewer.CharId;
        // 1. Login 7c mode-1 must carry real Merovingian alignment (3), not hardcoded Zion (1).
        var summaryRpc = await viewer.WaitForRpcAsync(r => TryParseFactionMode1(r.Bytes, out _), "7c mode-1 faction summary");
        Check.That(TryParseFactionMode1(summaryRpc.Bytes, out var summary), "Parse 7c mode-1");
        Check.Equal(viewer.CharId, summary.CharId, "7c mode-1 targets recipient charId");
        Check.Equal(FactionParityMeroId, summary.FactionId, "7c mode-1 factionId");
        Check.Equal((byte)3, summary.Alignment, "7c mode-1 alignment is Merovingian (3)");
        Check.Equal(FactionParityMeroName, summary.Name, "7c mode-1 faction name");
        Check.Equal(masterId, summary.MasterCharId, "7c mode-1 masterCharId");
        Check.Equal(FactionParityMoney, summary.Money, "7c mode-1 bank balance");

        // 2. Login 7c mode-2 must carry live captain online status (not stale DB is_online).
        var crewsRpc = await viewer.WaitForRpcAsync(r => TryParseFactionMode2(r.Bytes, out _), "7c mode-2 faction crews");
        Check.That(TryParseFactionMode2(crewsRpc.Bytes, out var crews), "Parse 7c mode-2");
        Check.Equal(3, crews.Count, "7c mode-2 has all 3 faction crews");

        var leadCrew = crews.Single(c => c.CrewId == FactionParityLeadCrewId);
        Check.That(leadCrew.MasterOnline, "Rank-1 lead captain is live online despite stale DB 0");
        Check.Equal((byte)1, leadCrew.Rank, "Lead crew rank 1");

        var offCrew = crews.Single(c => c.CrewId == FactionParityOffCrewId);
        Check.Equal(offlineCaptain, offCrew.MasterHandle, "Offline crew master handle");
        Check.That(!offCrew.MasterOnline, "Offline captain is live offline despite stale DB 1");
        Check.Equal((byte)2, offCrew.Rank, "Offline crew rank 2");

        var onCrew = crews.Single(c => c.CrewId == FactionParityOnCrewId);
        Check.Equal(onlineCaptain, onCrew.MasterHandle, "Online crew master handle");
        if (expectOnlineCaptain)
            Check.That(onCrew.MasterOnline, "Online captain is live online despite stale DB 0");
        Check.Equal((byte)3, onCrew.Rank, "Online crew rank 3");

        // 3. Client 80 f4 requests faction name and receives flushed 80 f5 reply.
        viewer.SendRpc("80 f4 01 02"); // malformed short 80 f4 ignored cleanly
        viewer.SendRpc(BuildFactionNameRequest(FactionParityMeroId));
        var nameRpc = await viewer.WaitForRpcAsync(r => r.Bytes.Length >= 7 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xf5, "80 f5 faction name");
        Check.Equal(FactionParityMeroId, BitConverter.ToUInt32(nameRpc.Bytes, 2), "80 f5 echoes factionId");
        string resolved = Encoding.Latin1.GetString(nameRpc.Bytes, 6, nameRpc.Bytes.Length - 6).Split('\0')[0];
        Check.Equal(FactionParityMeroName, resolved, "80 f5 faction name matches DB");
    }

    private static async Task FactionInfoParity(ScenarioContext context)
    {
        const string leadName = "FacLead", offName = "FacOff", onName = "FacOn", machName = "FacMach";
        await context.Database.ExecuteAsync($"""
            DELETE FROM crew_members WHERE crew_id IN ({FactionParityLeadCrewId},{FactionParityOffCrewId},{FactionParityOnCrewId},{FactionParityMachineCrewId});
            DELETE FROM crews WHERE id IN ({FactionParityLeadCrewId},{FactionParityOffCrewId},{FactionParityOnCrewId},{FactionParityMachineCrewId});
            DELETE FROM factions WHERE id IN ({FactionParityMeroId},{FactionParityMachineId});
            INSERT INTO factions (id,name,master_player_handle,money) VALUES
                ({FactionParityMeroId},'{FactionParityMeroName}','{leadName}',{FactionParityMoney}),
                ({FactionParityMachineId},'{FactionParityMachineName}','{machName}',900);
            INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
                ({FactionParityLeadCrewId},'{FactionParityLeadCrew}','{leadName}',0,3,{FactionParityMeroId},1),
                ({FactionParityOffCrewId},'{FactionParityOffCrew}','{offName}',0,3,{FactionParityMeroId},2),
                ({FactionParityOnCrewId},'{FactionParityOnCrew}','{onName}',0,3,{FactionParityMeroId},3),
                ({FactionParityMachineCrewId},'{FactionParityMachineCrew}','{machName}',0,2,{FactionParityMachineId},1);
            """);

        // Create offline captain row and quit it, leaving stale is_online=1 in DB.
        var offSeed = await context.AddPlayerAsync(new CharacterSeed(offName) { Organization = 3, CrewId = (int)FactionParityOffCrewId, FactionId = (int)FactionParityMeroId });
        await offSeed.EnterWorldAsync();
        await QuitAsync(offSeed);
        await context.Database.ExecuteAsync($"UPDATE characters SET is_online=1 WHERE charId={offSeed.CharId};");

        // Online rank-3 captain enters world first (with stale is_online=0 in DB).
        var onCap = await context.AddPlayerAsync(new CharacterSeed(onName) { Organization = 3, CrewId = (int)FactionParityOnCrewId, FactionId = (int)FactionParityMeroId });
        await onCap.EnterWorldAsync();
        await context.Database.ExecuteAsync($"UPDATE characters SET is_online=0 WHERE charId={onCap.CharId};");

        // Lead captain enters world and receives 7c mode-1 + mode-2.
        var lead = await context.AddPlayerAsync(new CharacterSeed(leadName) { Organization = 3, CrewId = (int)FactionParityLeadCrewId, FactionId = (int)FactionParityMeroId });
        await lead.EnterWorldAsync();

        await ProveFactionInfoParityAsync(lead, offName, onName);

        // Machine faction captain also receives Machine alignment (2) in 7c mode-1.
        var mach = await context.AddPlayerAsync(new CharacterSeed(machName) { Organization = 2, CrewId = (int)FactionParityMachineCrewId, FactionId = (int)FactionParityMachineId });
        await mach.EnterWorldAsync();
        var machSummaryRpc = await mach.WaitForRpcAsync(r => TryParseFactionMode1(r.Bytes, out _), "Machine 7c mode-1");
        Check.That(TryParseFactionMode1(machSummaryRpc.Bytes, out var machSummary), "Parse Machine 7c mode-1");
        Check.Equal((byte)2, machSummary.Alignment, "Machine faction alignment is 2");
        Check.Equal(FactionParityMachineName, machSummary.Name, "Machine faction name");
    }
}
