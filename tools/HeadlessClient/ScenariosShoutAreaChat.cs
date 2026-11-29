using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public static byte[] BuildChatRpc(byte channel, bool isShout, string text)
    {
        byte[] textBytes = Encoding.Latin1.GetBytes(text ?? string.Empty);
        var buf = new byte[10 + textBytes.Length + 1];
        buf[0] = 0x28;
        buf[1] = channel;
        buf[2] = isShout ? (byte)1 : (byte)0;
        BitConverter.TryWriteBytes(buf.AsSpan(3, 2), (ushort)8);
        BitConverter.TryWriteBytes(buf.AsSpan(8, 2), (ushort)(textBytes.Length + 1));
        textBytes.CopyTo(buf.AsSpan(10));
        buf[^1] = 0;
        return buf;
    }

    public readonly record struct ParsedAreaChat(byte Channel, bool IsShout, uint CharId, string Handle, string Text);

    public static bool TryParseAreaChat(byte[] rpc, out ParsedAreaChat parsed)
    {
        parsed = default;
        if (rpc == null || rpc.Length < 39 || rpc[0] != 0x2e) return false;
        byte channel = rpc[1];
        bool isShout = rpc[2] != 0;
        uint charId = BitConverter.ToUInt32(rpc, 3);
        int handleOff = (int)BitConverter.ToUInt32(rpc, 7);
        int msgOff = (int)BitConverter.ToUInt32(rpc, 11);
        if (handleOff != 36 || msgOff < 39 || msgOff + 2 > rpc.Length) return false;
        ushort handleLen = BitConverter.ToUInt16(rpc, handleOff);
        if (handleLen < 1 || handleOff + 2 + handleLen > rpc.Length) return false;
        ushort msgLen = BitConverter.ToUInt16(rpc, msgOff);
        if (msgLen < 1 || msgOff + 2 + msgLen > rpc.Length) return false;
        string handle = Encoding.Latin1.GetString(rpc, handleOff + 2, handleLen - 1);
        string text = Encoding.Latin1.GetString(rpc, msgOff + 2, msgLen - 1);
        parsed = new ParsedAreaChat(channel, isShout, charId, handle, text);
        return true;
    }

    public static IReadOnlyList<ParsedAreaChat> FindAreaChats(HeadlessPlayer listener)
    {
        var list = new List<ParsedAreaChat>();
        foreach (var r in listener.World.RpcSnapshot())
            if (TryParseAreaChat(r.Bytes, out var parsed))
                list.Add(parsed);
        return list;
    }

    public static async Task ProveShoutAndAreaChatAsync(HeadlessPlayer speaker, HeadlessPlayer near, HeadlessPlayer far, HeadlessPlayer? otherDistrict = null)
    {
        const string areaText = "qa area line nearby only";
        const string emoteText = "waves across mara";
        const string shoutText = "qa shout line across slums";

        int speakerChatBefore = FindAreaChats(speaker).Count;

        // 1. Area say (28 10 00) reaches near listener (2e 10 00), not far or other-district.
        speaker.SendRpc(BuildChatRpc(0x10, false, areaText));
        var nearAreaRpc = await near.WaitForRpcAsync(
            r => TryParseAreaChat(r.Bytes, out var c) && c.Channel == 0x10 && !c.IsShout && c.Text == areaText,
            "near listener receives 2e 10 00 area say");
        Check.That(TryParseAreaChat(nearAreaRpc.Bytes, out var nearArea) && nearArea.Handle == speaker.Handle,
            "Area say carries speaker handle");

        // 2. Free-text emote (28 20 00) reaches near listener (2e 20 00), not far or other-district.
        speaker.SendRpc(BuildChatRpc(0x20, false, emoteText));
        await near.WaitForRpcAsync(
            r => TryParseAreaChat(r.Bytes, out var c) && c.Channel == 0x20 && !c.IsShout && c.Text == emoteText,
            "near listener receives 2e 20 00 emote");

        // 3. Shout (28 10 01) reaches BOTH near AND far same-district listeners with bShout = 1 (2e 10 01).
        speaker.SendRpc(BuildChatRpc(0x10, true, shoutText));
        var nearShoutRpc = await near.WaitForRpcAsync(
            r => TryParseAreaChat(r.Bytes, out var c) && c.Channel == 0x10 && c.IsShout && c.Text == shoutText,
            "near listener receives 2e 10 01 shout");
        Check.Equal((byte)0x01, nearShoutRpc.Bytes[2], "near shout wire bShout byte is 1");

        var farShoutRpc = await far.WaitForRpcAsync(
            r => TryParseAreaChat(r.Bytes, out var c) && c.Channel == 0x10 && c.IsShout && c.Text == shoutText,
            "far listener receives 2e 10 01 shout");
        Check.Equal((byte)0x01, farShoutRpc.Bytes[2], "far shout wire bShout byte is 1");

        // Because the shout was sent AFTER area/emote and already arrived on far, verify neither area nor emote leaked to far.
        var farLines = FindAreaChats(far);
        Check.That(!farLines.Any(c => c.Text == areaText), "Far listener did not receive non-shout area say");
        Check.That(!farLines.Any(c => c.Text == emoteText), "Far listener did not receive non-shout emote");

        // 4. Reverse shout from far reaches speaker with bShout = 1 (2e 10 01).
        const string farReply = "qa far shout back";
        far.SendRpc(BuildChatRpc(0x10, true, farReply));
        var speakerGotFarShout = await speaker.WaitForRpcAsync(
            r => TryParseAreaChat(r.Bytes, out var c) && c.Channel == 0x10 && c.IsShout && c.Handle == far.Handle && c.Text == farReply,
            "speaker receives far listener shout 2e 10 01");
        Check.Equal((byte)0x01, speakerGotFarShout.Bytes[2], "reverse shout wire bShout byte is 1");

        // Speaker was never echoed their own area/emote/shout lines.
        var speakerLines = FindAreaChats(speaker).Skip(speakerChatBefore).ToList();
        Check.That(!speakerLines.Any(c => c.Handle == speaker.Handle), "Speaker receives no self-echo of own area/shout lines");

        // 5. Other-district listener receives neither area say, emote, nor shout (ordered barrier via /whereami 81 54).
        if (otherDistrict != null)
        {
            otherDistrict.SendRpc("81 54");
            await otherDistrict.WaitForRpcAsync(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x54,
                "other-district barrier 81 54");
            var otherLines = FindAreaChats(otherDistrict);
            Check.That(!otherLines.Any(c => c.Text == areaText || c.Text == emoteText || c.Text == shoutText || c.Text == farReply),
                "Other-district listener received no cross-district area or shout chat");
        }
    }

    private static async Task ShoutAreaChat(ScenarioContext context)
    {
        var speaker = await context.AddPlayerAsync(new CharacterSeed("ChatSpeaker") { DistrictId = 1, District = "slums", X = 17000, Y = 495, Z = 2300 });
        var near = await context.AddPlayerAsync(new CharacterSeed("ChatNear") { DistrictId = 1, District = "slums", X = 17120, Y = 495, Z = 2300 });
        var far = await context.AddPlayerAsync(new CharacterSeed("ChatFar") { DistrictId = 1, District = "slums", X = 23828, Y = 495, Z = 13984 });
        var otherDist = await context.AddPlayerAsync(new CharacterSeed("ChatDowntown") { DistrictId = 2, District = "dt", X = 17120, Y = 495, Z = 2300 });

        await speaker.EnterWorldAsync();
        await near.EnterWorldAsync();
        await far.EnterWorldAsync();
        await otherDist.EnterWorldAsync();

        await ProveShoutAndAreaChatAsync(speaker, near, far, otherDist);
    }
}
