using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>Stock 81 67 combat-log lines for direct heals and HOT ticks: self (7c00000c), caster (7c00001c), target (7c00001d).</summary>
public sealed class AbilityHealLinesMode : NativeQaMode
{
    public override string Name => "ability-heal-lines";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 45, 52, 77, 169, 1006 },
        24800, -1498,
        Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            "UPDATE characters SET healthC=500,healthM=500,innerStrC=1000,innerStrM=1000,y=495 WHERE charId=110",
            "UPDATE characters SET healthC=100,healthM=1000,innerStrC=1000,innerStrM=1000,x=24600,y=495,z=-1498 WHERE charId=6111",
            "DELETE FROM inventory WHERE charId=110"
        },
        hotbarAbilities: new ushort[] { 77, 169 },
        DevCommands: true,
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_DESPERATION_QA_HOLD_HEALTH"] = "1"
        },
        readyMessages: new[]
        {
            "CSR110 starts at full 500/500 HP with Repair RSI 1.0 (slot 1) and Emergency Repairs 1.0 (slot 2). QAFriend stands 2 m away wounded at 100/1000 HP (natural regen held).",
            "1. With nothing or yourself targeted, use Repair RSI 1.0 (slot 1): expect combat log \"Your Repair RSI 1.0 has restored 9 health to yourself.\" and PacketLog 81 67 ... 0c 00 00 7c 01 00 10 00 00 00 34 01 80 ... 07 ... 09 00 00 00 00 00 00 00.",
            "2. Target QAFriend and use Repair RSI 1.0 (slot 1): expect combat log \"You restore 9 health to QAFriend!\" and PacketLog 81 67 ... 1c 00 00 7c 01 00 10 00 00 00 34 01 80 ... 07 ... 09 00 00 00 00 00 00 00.",
            "3. Keep QAFriend targeted and use Emergency Repairs 1.0 (slot 2): expect five 2.5 s ticks reading \"You restore 2 health to QAFriend!\" (81 67 ... 1c 00 00 7c 01 00 10 00 00 00 a4 02 80 ... 07 ... 02 00 00 00 00 00 00 00).",
            "4. Send helper request {\"actor\":\"QAFriend\",\"action\":\"cast\",\"target\":\"CSR_Tester\",\"ability\":77}: expect combat log \"QAFriend restores you for 9 health!\" and PacketLog 81 67 ... 1d 00 00 7c 00 00 10 00 00 00 34 01 80 ... 07 ... 09 00 00 00 00 00 00 00."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var friend = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
        context.Helpers.Add("QAFriend", friend);
        await friend.EnterWorldAsync();
        int viewAt = friend.World.ViewSnapshot().Count;
        friend.SendChat("?health 100");
        await EvidenceRetestWire.ViewSinceAsync(friend, viewAt, 2, "02 80 80 80 40 64 00");
        return Array.Empty<byte>();
    }
}
