using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint PlayerDetailsShortCrewId = 9211, PlayerDetailsLongCrewId = 9212;
    public const uint PlayerDetailsLongFactionId = 9201, PlayerDetailsShortFactionId = 9202;
    public const string PlayerDetailsShortCrew = "QACrew";
    public const string PlayerDetailsLongFaction = "QAFactionDetailsCheck";
    public const string PlayerDetailsLongCrew = "QALongCrewNameTest";
    public const string PlayerDetailsShortFaction = "QAFac";
    public const string PlayerDetailsFriendBio = "Mara details verification bio.";
    public const string PlayerDetailsOtherBio = "Second peer bio.";

    public static string PlayerDetailsEnsureTraitColumnSql() =>
        "SET @trait_ddl=(SELECT IF(COUNT(*)=0,'ALTER TABLE characters ADD COLUMN trait_id INT UNSIGNED NULL DEFAULT NULL','DO 0') " +
        "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='characters' AND COLUMN_NAME='trait_id'); " +
        "PREPARE trait_statement FROM @trait_ddl; EXECUTE trait_statement; DEALLOCATE PREPARE trait_statement;";

    private static string SeedTraitAttributesSql(string handle, uint trait) =>
        $"DELETE FROM char_abilities WHERE char_id=(SELECT charId FROM characters WHERE handle='{handle}') AND slot IN (598,599,601,602,604);\n" +
        string.Join("\n", CharacterAttributes.All.Select(a =>
            $"INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) " +
            $"SELECT charId,{CharacterAttributes.SlotOf(a)},{CharacterAttributes.RowValueOf(a)},{CharacterAttributes.BaseValue(a, trait)},0 " +
            $"FROM characters WHERE handle='{handle}';"));

    public static string PlayerDetailsSeedSql(string friendHandle, string otherHandle) => $"""
        {PlayerDetailsEnsureTraitColumnSql()}
        DELETE FROM crew_members WHERE crew_id IN ({PlayerDetailsShortCrewId},{PlayerDetailsLongCrewId});
        DELETE FROM crews WHERE id IN ({PlayerDetailsShortCrewId},{PlayerDetailsLongCrewId});
        DELETE FROM factions WHERE id IN ({PlayerDetailsLongFactionId},{PlayerDetailsShortFactionId});
        INSERT INTO factions (id,name,master_player_handle,money) VALUES
            ({PlayerDetailsLongFactionId},'{PlayerDetailsLongFaction}','{friendHandle}',0),
            ({PlayerDetailsShortFactionId},'{PlayerDetailsShortFaction}','{otherHandle}',0);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
            ({PlayerDetailsShortCrewId},'{PlayerDetailsShortCrew}','{friendHandle}',0,1,{PlayerDetailsLongFactionId},1),
            ({PlayerDetailsLongCrewId},'{PlayerDetailsLongCrew}','{otherHandle}',0,2,{PlayerDetailsShortFactionId},1);
        UPDATE characters SET firstName='Ada',lastName='Vance',trait_id=308,alignment=1,conquest_points=42,
            crewId={PlayerDetailsShortCrewId},factionId={PlayerDetailsLongFactionId},
            background='{PlayerDetailsFriendBio}' WHERE handle='{friendHandle}';
        UPDATE characters SET firstName='Cole',lastName='Mercer',trait_id=304,alignment=2,conquest_points=7,
            crewId={PlayerDetailsLongCrewId},factionId={PlayerDetailsShortFactionId},
            background='{PlayerDetailsOtherBio}' WHERE handle='{otherHandle}';
        {SeedTraitAttributesSql(friendHandle, 308)}
        {SeedTraitAttributesSql(otherHandle, 304)}
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT crewId,charId,1,0,NOW() FROM characters WHERE handle IN ('{friendHandle}','{otherHandle}');
        """;

    public sealed record ParsedPlayerDetails(
        uint CharId,
        uint Status,
        string Handle,
        string? FirstName,
        string? LastName,
        uint TraitId,
        byte Alignment,
        ushort CrewOffset,
        string? CrewName,
        ushort FactionOffset,
        string? FactionName,
        uint ConquestPoints);

    private static string? ReadDetailsString(byte[] packet, ushort offset)
    {
        if (offset == 0) return null;
        Check.That(offset >= 29 && offset + 3 <= packet.Length, $"Valid details string offset {offset}");
        ushort size = BitConverter.ToUInt16(packet, offset);
        Check.That(size >= 1 && offset + 2 + size <= packet.Length, $"Valid details string length {size} at {offset}");
        Check.Equal((byte)0, packet[offset + 2 + size - 1], $"NUL terminator at details offset {offset}");
        return Encoding.Latin1.GetString(packet, offset + 2, size - 1);
    }

    public static ParsedPlayerDetails ParsePlayerDetails(byte[] packet)
    {
        Check.That(packet.Length >= 29 && packet[0] == 0x81 && packet[1] == 0x93, "81 93 header");
        uint charId = BitConverter.ToUInt32(packet, 2);
        ushort handleOffset = BitConverter.ToUInt16(packet, 6);
        uint status = BitConverter.ToUInt32(packet, 8);
        ushort firstOffset = BitConverter.ToUInt16(packet, 12);
        ushort lastOffset = BitConverter.ToUInt16(packet, 14);
        uint traitId = BitConverter.ToUInt32(packet, 16);
        byte alignment = packet[20];
        ushort crewOffset = BitConverter.ToUInt16(packet, 21);
        ushort factionOffset = BitConverter.ToUInt16(packet, 23);
        uint conquest = BitConverter.ToUInt32(packet, 25);
        Check.Equal((ushort)29, handleOffset, "Handle offset is always 29");
        return new ParsedPlayerDetails(
            charId,
            status,
            ReadDetailsString(packet, handleOffset)!,
            ReadDetailsString(packet, firstOffset),
            ReadDetailsString(packet, lastOffset),
            traitId,
            alignment,
            crewOffset,
            ReadDetailsString(packet, crewOffset),
            factionOffset,
            ReadDetailsString(packet, factionOffset),
            conquest);
    }

    private static byte[] BuildDetailsRequestByName(string handle) =>
        WireFormat.FromHex("81 92 00 00 00 00 08 00").Concat(Sized(handle)).ToArray();

    private static byte[] BuildDetailsRequestById(uint charId) =>
        new byte[] { 0x81, 0x92 }.Concat(BitConverter.GetBytes(charId)).Concat(new byte[] { 0, 0 }).ToArray();

    private static async Task<(ParsedPlayerDetails Details, string Background)> RequestDetailsFoundAsync(
        HeadlessPlayer viewer, byte[] request)
    {
        viewer.SendRpc(request);
        var detailsRpc = await viewer.WaitForRpcAsync(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x93, "81 93 details");
        var bgRpc = await viewer.WaitForRpcAsync(r => r.Bytes.Length >= 7 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x98, "81 98 background");
        var details = ParsePlayerDetails(detailsRpc.Bytes);
        Check.Equal(0u, details.Status, "Details lookup succeeded");
        ushort bgSize = BitConverter.ToUInt16(bgRpc.Bytes, 5);
        Check.Equal(7 + bgSize, bgRpc.Bytes.Length, "81 98 length matches sized background");
        string bg = Encoding.Latin1.GetString(bgRpc.Bytes, 7, bgSize - 1);
        return (details, bg);
    }

    public static async Task ProvePlayerDetailsAsync(
        HeadlessPlayer viewer, uint friendId, string friendHandle, uint otherId, string otherHandle)
    {
        // 1) Short crew (6) + long faction (21) + trait 308
        var (friend, friendBg) = await RequestDetailsFoundAsync(viewer, BuildDetailsRequestByName(friendHandle));
        Check.Equal(friendId, friend.CharId, "Friend charId");
        Check.Equal(friendHandle, friend.Handle, "Friend handle");
        Check.Equal("Ada", friend.FirstName, "Friend first name");
        Check.Equal("Vance", friend.LastName, "Friend last name");
        Check.Equal(308u, friend.TraitId, "Friend trait 308");
        Check.Equal((byte)1, friend.Alignment, "Friend Zion alignment");
        Check.Equal(PlayerDetailsShortCrew, friend.CrewName, "Friend short crew");
        Check.Equal(PlayerDetailsLongFaction, friend.FactionName, "Friend long faction");
        Check.Equal(42u, friend.ConquestPoints, "Friend conquest points");
        Check.Equal(PlayerDetailsFriendBio, friendBg, "Friend background");

        // 2) Long crew (18) + short faction (5) + trait 304
        var (other, otherBg) = await RequestDetailsFoundAsync(viewer, BuildDetailsRequestByName(otherHandle));
        Check.Equal(otherId, other.CharId, "Other charId");
        Check.Equal(otherHandle, other.Handle, "Other handle");
        Check.Equal("Cole", other.FirstName, "Other first name");
        Check.Equal("Mercer", other.LastName, "Other last name");
        Check.Equal(304u, other.TraitId, "Other trait 304");
        Check.Equal((byte)2, other.Alignment, "Other Machine alignment");
        Check.Equal(PlayerDetailsLongCrew, other.CrewName, "Other long crew");
        Check.Equal(PlayerDetailsShortFaction, other.FactionName, "Other short faction");
        Check.Equal(7u, other.ConquestPoints, "Other conquest points");
        Check.Equal(PlayerDetailsOtherBio, otherBg, "Other background");

        // 3) Case-insensitive lookup returns canonical DB handle
        var (lower, _) = await RequestDetailsFoundAsync(viewer, BuildDetailsRequestByName(friendHandle.ToLowerInvariant()));
        Check.Equal(friendHandle, lower.Handle, "Canonical DB handle casing");

        // 4) CharacterID-only lookup (nameOffset = 0)
        var (byId, byIdBg) = await RequestDetailsFoundAsync(viewer, BuildDetailsRequestById(otherId));
        Check.Equal(otherId, byId.CharId, "ID lookup charId");
        Check.Equal(otherHandle, byId.Handle, "ID lookup handle");
        Check.Equal(PlayerDetailsShortFaction, byId.FactionName, "ID lookup faction");
        Check.Equal(PlayerDetailsOtherBio, byIdBg, "ID lookup background");

        // 5) Missing handle returns retail not-found status 0x0c0001f6 and no 81 98
        int bgCountBeforeMissing = viewer.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x98);
        viewer.SendRpc(BuildDetailsRequestByName("NoSuchPlayer999"));
        var missingRpc = await viewer.WaitForRpcAsync(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x93, "81 93 not found");
        var missing = ParsePlayerDetails(missingRpc.Bytes);
        Check.Equal(ServerPackets.PlayerDetailsNotFound, missing.Status, "Not-found status 0x0c0001f6");
        Check.Equal(0u, missing.CharId, "Not-found charId is 0");
        Check.Equal("NoSuchPlayer999", missing.Handle, "Not-found echoes requested handle");
        Check.Equal((ushort)0, missing.CrewOffset, "Not-found crew offset is 0");
        Check.Equal((ushort)0, missing.FactionOffset, "Not-found faction offset is 0");
        Check.Equal(bgCountBeforeMissing,
            viewer.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x98),
            "Not-found emits no 81 98 background");
    }

    private static async Task PlayerDetails(ScenarioContext context)
    {
        var viewer = await context.AddPlayerAsync(new CharacterSeed("DetailsViewer"));
        var friend = await context.AddPlayerAsync(new CharacterSeed("DetailsFriend"));
        var other = await context.AddPlayerAsync(new CharacterSeed("DetailsOther"));
        var legacy = await context.AddPlayerAsync(new CharacterSeed("DetailsLegacy"));
        var deleted = await context.AddPlayerAsync(new CharacterSeed("DetailsDeleted"));

        await context.Database.ExecuteAsync(PlayerDetailsSeedSql(friend.Handle, other.Handle));
        await context.Database.ExecuteAsync($"""
            UPDATE characters SET firstName='Pat',lastName='NullTrait',trait_id=NULL,alignment=0,conquest_points=0,
                crewId=0,factionId=0,background='Legacy bio' WHERE charId={legacy.CharId};
            UPDATE characters SET is_deleted=1 WHERE charId={deleted.CharId};
            """);

        await viewer.EnterWorldAsync();
        await ProvePlayerDetailsAsync(viewer, friend.CharId, friend.Handle, other.CharId, other.Handle);

        // Unaffiliated character with NULL trait_id resolves to legacy trait 299 and zero crew/faction offsets.
        var (legacyDetails, legacyBg) = await RequestDetailsFoundAsync(viewer, BuildDetailsRequestByName(legacy.Handle));
        Check.Equal(CharacterPersonality.Legacy, legacyDetails.TraitId, "NULL trait_id resolves to legacy 299");
        Check.Equal((ushort)0, legacyDetails.CrewOffset, "Unaffiliated crew offset 0");
        Check.Equal((ushort)0, legacyDetails.FactionOffset, "Unaffiliated faction offset 0");
        Check.Equal("Legacy bio", legacyBg, "Unaffiliated background");

        // Deleted character returns not-found status 0x0c0001f6.
        viewer.SendRpc(BuildDetailsRequestByName(deleted.Handle));
        var delRpc = await viewer.WaitForRpcAsync(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x93, "81 93 deleted not found");
        Check.Equal(ServerPackets.PlayerDetailsNotFound, ParsePlayerDetails(delRpc.Bytes).Status, "Deleted char returns not found");

        // Malformed 81 92 packets are safely ignored and leave the session healthy.
        foreach (string bad in new[]
        {
            "81 92",
            "81 92 00 00 00 00 09 00 01 00 00",
            "81 92 00 00 00 00 08 00 02 00 41",
            "81 92 00 00 00 00 08 00 01 00 00 99"
        })
        {
            viewer.SendRpc(bad);
        }

        // Session still answers a valid details request cleanly afterwards.
        var (stillOk, _) = await RequestDetailsFoundAsync(viewer, BuildDetailsRequestByName(friend.Handle));
        Check.Equal(PlayerDetailsLongFaction, stillOk.FactionName, "Valid lookup works after malformed requests");
        Check.Equal(0, viewer.World.Problems.Count, "No protocol problems");
    }
}
