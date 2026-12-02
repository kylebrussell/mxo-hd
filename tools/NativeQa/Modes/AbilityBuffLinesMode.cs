using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>Stock 81 67 buff activation and refresh combat-log lines on CSR110 and nearby QAFriend.</summary>
public sealed class AbilityBuffLinesMode : NativeQaMode
{
    public override string Name => "ability-buff-lines";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 12, 1099, 1100, 314, 322 },
        24800, -1498,
        Array.Empty<string>(),
        Array.Empty<string>(),
        new[]
        {
            "UPDATE characters SET y=495,healthC=500,healthM=500,innerStrC=1000,innerStrM=1000 WHERE charId=110",
            "UPDATE characters SET x=25000,y=495,z=-1498,healthC=500,healthM=500,innerStrC=1000,innerStrM=1000 WHERE charId=6111"
        },
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0"
        },
        readyMessages: new[]
        {
            "CSR110 starts at level 50 with hotbar slot 1 Hyper-Speed (12), slot 2 Hyper-Block (1099), slot 3 Hyper-Deflect (1100), slot 4 Upgrade Attacks (314), slot 5 Bolster Health 2.0 (322). QAFriend stands 2 m away.",
            "1. Use Hyper-Speed (slot 1) twice: first use prints \"Your movement speed increases by 45 percent!\" (81 67 ... e6 00 00 7c 01 0c 00 00 00 ... 08 ... 2d 00 00 00 00 00 00 00); second use prints \"You have refreshed your already running Hyper-Speed ability.\" (81 67 ... 4f 01 00 7a 01 0c 00 00 00 ... 00 ... 01 00 9f 00 00 01) before off=1, then the 45% line again.",
            "2. Use Hyper-Block (slot 2) -> \"You activate Hyper-Block.\" (7c000235, [52, 0]); then use Hyper-Deflect (slot 3) -> \"You have refreshed your already running Hyper-Deflect ability.\" (7a00014f, type 00, vals=[c6002496]) before Hyper-Block off=1, then \"You activate Hyper-Deflect.\" (7c000235, [77, 0]).",
            "3. Use Upgrade Attacks (slot 4) -> \"Your Upgrade Attacks increases your Viral Accuracy by 108 points.\" (c6000029, [108, 0]). Wait 20 s for expiry -> 80 bc off=1 with NO 81 67 expiry line.",
            "4. Target QAFriend and use Bolster Health 2.0 (slot 5) -> \"Your Bolster Health 2.0 boosts QAFriend's health by 200.\" (7c000026, [200, 0]); QAFriend receives 7c000027. Optionally send helper {\"actor\":\"QAFriend\",\"action\":\"cast\",\"target\":\"CSR_Tester\",\"ability\":322} twice (8 s reuse) to observe 7c000027 and refresh 7a000150 on CSR110."
        },
        loadAbilityAncestors: true,
        hotbarAbilities: new ushort[] { 12, 1099, 1100, 314, 322 });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var helper = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend", stockCharacterLoad: true);
        context.Helpers.Add("QAFriend", helper);
        await helper.EnterWorldAsync();
        return Array.Empty<byte>();
    }
}
