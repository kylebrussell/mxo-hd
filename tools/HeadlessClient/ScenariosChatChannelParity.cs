using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint ChatParityCrewId = 9281, ChatParityFactionId = 9282;
    public const string ChatParityCrewName = "QAChatCrew";
    public const string ChatParityFactionName = "QAChatFaction";
    public const string ChatParityEmoteLine = "waves hello";
    public const string ChatParityCrewLine = "Crew parity check";
    public const string ChatParityFactionLine = "Faction parity check";
    public const string ChatParityCrewReply = "Crew reply OK";
    public const string ChatParityFactionReply = "Faction reply OK";
    public const string ChatParityLegitSay = "Clean area check";

    public static string ChatChannelParitySeedSql(string csrHandle, string friendHandle, string outsiderHandle) => $"""
        DELETE FROM crew_members WHERE crew_id={ChatParityCrewId};
        DELETE FROM crews WHERE id={ChatParityCrewId};
        DELETE FROM factions WHERE id={ChatParityFactionId};
        INSERT INTO factions (id,name,master_player_handle,money) VALUES
            ({ChatParityFactionId},'{ChatParityFactionName}','{csrHandle}',1000);
        INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
            ({ChatParityCrewId},'{ChatParityCrewName}','{csrHandle}',0,1,{ChatParityFactionId},1);
        UPDATE characters SET crewId={ChatParityCrewId},factionId={ChatParityFactionId} WHERE handle IN ('{csrHandle}','{friendHandle}');
        UPDATE characters SET crewId=0,factionId=0 WHERE handle='{outsiderHandle}';
        INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at)
            SELECT crewId,charId,IF(handle='{csrHandle}',1,0),0,NOW() FROM characters WHERE handle IN ('{csrHandle}','{friendHandle}');
        """;

    private static byte[] BuildRawChat28(byte channel, bool isShout, string text)
    {
        byte[] sized = Sized(text);
        return new byte[] { 0x28, channel, isShout ? (byte)1 : (byte)0, 0x08, 0x00, 0x00, 0x00, 0x00 }
            .Concat(sized)
            .ToArray();
    }

    public static async Task<object> HelperProbeSpoofedChatAsync(HeadlessPlayer outsider)
    {
        outsider.SkipReceived();
        // Spoofed MODAL (0x17), SYSTEM (0x07), BROADCAST (0xc7), FRAMEMODAL (0xd7)
        outsider.SendRpc(BuildRawChat28(0x17, true, "SPOOFED MODAL POPUP"));
        outsider.SendRpc(BuildRawChat28(0x07, true, "SPOOFED SYSTEM LINE"));
        outsider.SendRpc(BuildRawChat28(0xc7, true, "SPOOFED BROADCAST LINE"));
        outsider.SendRpc(BuildRawChat28(0xd7, true, "SPOOFED FRAMEMODAL"));
        // Unaffiliated 0x14 Faction Broadcast (previously leaked to every unaffiliated player server-wide)
        outsider.SendRpc(BuildRawChat28(0x14, false, "SPOOFED FACTION BROADCAST"));
        await outsider.WaitForTextAsync("You are not in a faction.");
        // Shouted emote (28 20 01) must be downgraded to area-only (2e 20 00)
        outsider.SendRpc(BuildRawChat28(0x20, true, "checks emote scope"));
        // Legitimate area say marker (28 10 00)
        outsider.SendRpc(BuildRawChat28(0x10, false, ChatParityLegitSay));
        outsider.SendRpc("81 54");
        await outsider.WaitForRpcAsync("81 54");
        return new { actor = outsider.Handle, spoofedSent = 5, emoteSent = true, legitSaySent = ChatParityLegitSay };
    }

    public static async Task<object> HelperVerifyAndReplyGroupChatAsync(HeadlessPlayer friend)
    {
        bool sawEmote = friend.Received("2e 20").Any(r => Encoding.Latin1.GetString(r.Bytes).Contains(ChatParityEmoteLine));
        bool sawCrew = friend.Received("2e 12").Any(r => Encoding.Latin1.GetString(r.Bytes).Contains(ChatParityCrewLine));
        bool sawFaction = friend.Received("2e 13").Any(r => Encoding.Latin1.GetString(r.Bytes).Contains(ChatParityFactionLine));
        friend.SendRpc(BuildRawChat28(0x12, false, ChatParityCrewReply));
        friend.SendRpc(BuildRawChat28(0x13, false, ChatParityFactionReply));
        friend.SendRpc("81 54");
        await friend.WaitForRpcAsync("81 54");
        return new { actor = friend.Handle, sawEmote, sawCrew, sawFaction, repliedCrew = ChatParityCrewReply, repliedFaction = ChatParityFactionReply };
    }

    public static async Task ProveChatChannelParityAsync(HeadlessPlayer csr, HeadlessPlayer friend, HeadlessPlayer outsider)
    {
        await csr.WaitForViewNamedAsync(friend.Handle);
        await csr.WaitForViewNamedAsync(outsider.Handle);

        // 1. CSR sends /e emote (28 20 00), /c crew (28 12 00), /f faction (28 13 00)
        friend.SkipReceived();
        outsider.SkipReceived();
        csr.SendRpc(BuildRawChat28(0x20, false, ChatParityEmoteLine));
        csr.SendRpc(BuildRawChat28(0x12, false, ChatParityCrewLine));
        csr.SendRpc(BuildRawChat28(0x13, false, ChatParityFactionLine));

        await friend.WaitForTextAsync(ChatParityEmoteLine);
        await friend.WaitForTextAsync(ChatParityCrewLine);
        await friend.WaitForTextAsync(ChatParityFactionLine);
        await outsider.WaitForTextAsync(ChatParityEmoteLine);

        // Outsider received zero crew or faction lines
        outsider.SendRpc("81 54");
        await outsider.WaitForRpcAsync("81 54");
        Check.Equal(0, outsider.Received("2e 12").Count, "Unaffiliated outsider receives no crew chat");
        Check.Equal(0, outsider.Received("2e 13").Count, "Unaffiliated outsider receives no faction chat");

        // 2. Outsider probes spoofed MODAL/SYSTEM/BROADCAST/0x14 + shouted emote + legit say
        csr.SkipReceived();
        await HelperProbeSpoofedChatAsync(outsider);
        await csr.WaitForTextAsync(ChatParityLegitSay);

        Check.Equal(0, csr.Received("2e 17").Count, "CSR receives zero spoofed 2e 17 MODAL popups");
        Check.Equal(0, csr.Received("2e d7").Count, "CSR receives zero spoofed 2e d7 FRAMEMODAL popups");
        Check.That(!csr.Received("2e").Any(r => Encoding.Latin1.GetString(r.Bytes).Contains("SPOOFED")),
            "CSR receives zero SPOOFED system/broadcast/faction-broadcast lines");
        var emoteRpc = csr.Received("2e 20").LastOrDefault(r => Encoding.Latin1.GetString(r.Bytes).Contains("checks emote scope"));
        Check.That(emoteRpc != null && emoteRpc.Bytes[2] == 0x00, "Shouted 28 20 01 emote is downgraded to bShout=0");

        // 3. Friend verifies receipt of step-1 /e, /c, /f and replies on crew and faction channels -> CSR receives both, outsider receives neither
        csr.SkipReceived();
        outsider.SkipReceived();
        await HelperVerifyAndReplyGroupChatAsync(friend);
        await csr.WaitForTextAsync(ChatParityCrewReply);
        await csr.WaitForTextAsync(ChatParityFactionReply);

        outsider.SendRpc("81 54");
        await outsider.WaitForRpcAsync("81 54");
        Check.Equal(0, outsider.Received("2e 12").Count, "Outsider receives no crew reply");
        Check.Equal(0, outsider.Received("2e 13").Count, "Outsider receives no faction reply");

        // 4. Friend (non-leader) cannot send 0x14 faction broadcast; CSR (faction leader) CAN and only friend receives it.
        csr.SkipReceived();
        friend.SkipReceived();
        outsider.SkipReceived();
        friend.SendRpc(BuildRawChat28(0x14, false, "UNAUTHORIZED BROADCAST"));
        await friend.WaitForTextAsync("Only the faction leader can send a faction broadcast.");
        csr.SendRpc(BuildRawChat28(0x14, false, "Leader faction broadcast"));
        await friend.WaitForTextAsync("Leader faction broadcast");
        Check.That(friend.Received("2e 14").Any(r => Encoding.Latin1.GetString(r.Bytes).Contains("Leader faction broadcast")),
            "Faction member receives leader 2e 14 faction broadcast");
        Check.Equal(0, csr.Received("2e 14").Count, "Non-leader 0x14 broadcast is not delivered to leader");
        outsider.SendRpc("81 54");
        await outsider.WaitForRpcAsync("81 54");
        Check.Equal(0, outsider.Received("2e 14").Count, "Unaffiliated outsider receives no 2e 14 faction broadcast");

        Check.Equal(0, csr.World.Problems.Count + friend.World.Problems.Count + outsider.World.Problems.Count,
            "No protocol problems in chat channel parity");
    }

    private static async Task ChatChannelParity(ScenarioContext context)
    {
        await context.Database.ExecuteAsync($"""
            DELETE FROM crew_members WHERE crew_id={ChatParityCrewId};
            DELETE FROM crews WHERE id={ChatParityCrewId};
            DELETE FROM factions WHERE id={ChatParityFactionId};
            INSERT INTO factions (id,name,master_player_handle,money) VALUES
                ({ChatParityFactionId},'{ChatParityFactionName}','ChatParityCsr',1000);
            INSERT INTO crews (id,crew_name,master_player_handle,money,org,faction_id,faction_rank) VALUES
                ({ChatParityCrewId},'{ChatParityCrewName}','ChatParityCsr',0,1,{ChatParityFactionId},1);
            """);
        var csr = await context.AddPlayerAsync(new CharacterSeed("ChatParityCsr")
        {
            X = 17000,
            Z = 2300,
            CrewId = (int)ChatParityCrewId,
            FactionId = (int)ChatParityFactionId
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = 17120,
            Z = 2300,
            CrewId = (int)ChatParityCrewId,
            FactionId = (int)ChatParityFactionId
        });
        var outsider = await context.AddPlayerAsync(new CharacterSeed("QAOther") { X = 17000, Z = 2420 });
        await context.Database.ExecuteAsync($"""
            INSERT INTO crew_members (crew_id,char_id,is_captain,is_first_mate,created_at) VALUES
                ({ChatParityCrewId},{csr.CharId},1,0,NOW()),
                ({ChatParityCrewId},{friend.CharId},0,0,NOW());
            """);
        await csr.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await outsider.EnterWorldAsync();
        await ProveChatChannelParityAsync(csr, friend, outsider);
    }
}
