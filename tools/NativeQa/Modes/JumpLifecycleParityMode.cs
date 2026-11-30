using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class JumpLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.JumpLifeOwnerX;
    private const int FriendX = Scenarios.JumpLifeFriendX;
    private const int Y = Scenarios.JumpLifeY;
    private const int Z = Scenarios.JumpLifeZ;
    private const int FarZ = Scenarios.JumpLifeFarZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "jump-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 184, 11 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            "UPDATE char_abilities SET level=CASE WHEN ability_id=2147672064 THEN 1 ELSE 10 END WHERE char_id=110;",
            $"UPDATE characters SET district='sl',districtId=1,level=10,exp={PlayerProgression.ExperienceForLevel(10)},x={CsrX},y={Y},z={Z},rotation=128,cash=500,innerStrC=100,innerStrM=100 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR is level 10 with Hyper-Jump (11) loaded and 100 IS, facing south along open NAV toward ({CsrX},{Y},{FarZ}); {Friend} stands beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (Hyper-Jump > 30 m aborts active Secure Trade): Submit {{\"actor\":\"{Friend}\",\"action\":\"jump-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Activate Hyper-Jump (or put Hyper-Jump on hotbar / Ctrl+Space) and jump > 30 m south down the street -> CSR's Trade window closes automatically (81 87 23 00 00 0e, 'Trade cancelled: you are too far apart.').",
            $"Step 2 (verify partner saw trade abort): Submit {{\"actor\":\"{Friend}\",\"action\":\"jump-lifecycle\",\"step\":\"verify-aborted\"}} -> confirms {Friend} received 'Trade cancelled: you are too far apart.' and 81 87 23 00 00 0e.",
            $"Step 3 (control — return in range -> Secure Trade reopens cleanly): Walk or Hyper-Jump back near {Friend} at ({CsrX},{Y},{Z}). Submit {{\"actor\":\"{Friend}\",\"action\":\"jump-lifecycle\",\"step\":\"open-trade\"}} -> Trade window opens cleanly (81 84); click Cancel -> closes cleanly (81 87); 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z), (CsrX, FarZ) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveJumpLifecycleParityAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for jump-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "verify-aborted" => Scenarios.HelperVerifyJumpAbortedTradeAsync(actor),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade, verify-aborted, or cancel-trade.")
        };
    }
}
