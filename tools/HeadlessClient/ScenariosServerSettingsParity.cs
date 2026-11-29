using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string ServerSettingsEnvEvents = "WR_RezEvents=SatiSky;EventSlot1_Effect=;EventSlot2_Effect=flyman_idle3";

    private static (string Key, byte[] Data) ParseServerSettingRpc(byte[] record)
    {
        Check.That(record.Length >= 9, $"RPC 3a record too short ({record.Length} bytes): {WireFormat.ToHex(record)}");
        Check.Equal((byte)0x3a, record[0], "RPC 3a opcode");
        ushort keyOffset = BitConverter.ToUInt16(record, 1);
        ushort dataOffset = BitConverter.ToUInt16(record, 3);
        Check.Equal((ushort)5, keyOffset, $"RPC 3a ConsoleString offset must be 5: {WireFormat.ToHex(record)}");
        ushort keyLen = BitConverter.ToUInt16(record, keyOffset);
        Check.That(keyLen >= 1 && keyOffset + 2 + keyLen <= record.Length,
            $"RPC 3a key length {keyLen} out of bounds: {WireFormat.ToHex(record)}");
        Check.Equal((byte)0x00, record[keyOffset + 2 + keyLen - 1],
            $"RPC 3a ConsoleString must be NUL-terminated: {WireFormat.ToHex(record)}");
        Check.Equal((ushort)(keyOffset + 2 + keyLen), dataOffset,
            $"RPC 3a Data offset must immediately follow NUL-terminated key: {WireFormat.ToHex(record)}");
        Check.That(dataOffset + 2 <= record.Length, $"RPC 3a Data length out of bounds: {WireFormat.ToHex(record)}");
        ushort dataLen = BitConverter.ToUInt16(record, dataOffset);
        Check.Equal(dataOffset + 2 + dataLen, record.Length,
            $"RPC 3a total record length must match Data array end: {WireFormat.ToHex(record)}");
        string key = Encoding.ASCII.GetString(record, keyOffset + 2, keyLen - 1);
        byte[] data = record.Skip(dataOffset + 2).Take(dataLen).ToArray();
        return (key, data);
    }

    public static void VerifyWorldEntryServerSettings(HeadlessPlayer player)
    {
        var all3a = player.World.RpcSnapshot().Where(r => r.Bytes.Length > 0 && r.Bytes[0] == 0x3a).ToList();
        Check.That(all3a.Count >= 6, $"Expected at least 6 RPC 3a server settings on world entry, got {all3a.Count}");

        var parsed = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        foreach (var record in all3a)
        {
            var (key, data) = ParseServerSettingRpc(record.Bytes);
            parsed[key] = data;
        }

        Check.That(parsed.TryGetValue("PvPServer", out var pvpServer) && pvpServer.Length == 4, "PvPServer u32 received");
        Check.That(parsed.TryGetValue("PvPMaxSafeLevel", out var safeLevel) && safeLevel.Length == 4, "PvPMaxSafeLevel u32 received");
        Check.That(parsed.TryGetValue("FixedBinkIDOverride", out var bink) && bink.Length == 2 && BitConverter.ToUInt16(bink, 0) == 32,
            "FixedBinkIDOverride u16=32 received with exact 2-byte retail payload");
        Check.That(parsed.TryGetValue("WR_RezEvents", out var rez) && Encoding.ASCII.GetString(rez) == "SatiSky\0",
            "WR_RezEvents=\"SatiSky\\0\" received");
        Check.That(parsed.TryGetValue("EventSlot1_Effect", out var slot1) && slot1.Length == 0,
            "EventSlot1_Effect=\"\" received as empty 0-byte Data array");
        Check.That(parsed.TryGetValue("EventSlot2_Effect", out var slot2) && Encoding.ASCII.GetString(slot2) == "flyman_idle3\0",
            "EventSlot2_Effect=\"flyman_idle3\\0\" received");
        Check.That(parsed.TryGetValue("CheckMotdTimestamp", out var motd) && motd.Length == 4 && BitConverter.ToUInt32(motd, 0) == 1u,
            "CheckMotdTimestamp received as well-formed retail 3a 05 00 setting");
        Check.Equal(0, player.World.Problems.Count, "World framing clean after server settings");
    }

    private static async Task ServerSettingsParity(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("SettingsViewer"));
        await player.EnterWorldAsync();
        VerifyWorldEntryServerSettings(player);
    }
}
