using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static bool IsPlayerViewDebugNotice(byte[] rpc)
    {
        if (rpc == null || rpc.Length < 2 || rpc[0] != 0x2e) return false;
        string text = System.Text.Encoding.Latin1.GetString(rpc);
        return text.Contains("with new View ID", StringComparison.OrdinalIgnoreCase) ||
               text.Contains("with View ID", StringComparison.OrdinalIgnoreCase) ||
               text.Contains("jacked out!", StringComparison.OrdinalIgnoreCase);
    }

    private static byte[] PlayerViewMovePacket(float x, float y, float z) =>
        WireFormat.FromHex("02 00 01 08")
            .Concat(BitConverter.GetBytes(x))
            .Concat(BitConverter.GetBytes(y))
            .Concat(BitConverter.GetBytes(z))
            .ToArray();

    public static async Task<object> HelperMovePlayerViewAsync(HeadlessPlayer actor, float x, float y, float z, string phase)
    {
        actor.World.SendViewList(PlayerViewMovePacket(x, y, z));
        await Task.Delay(350);
        return new { actor = actor.Handle, phase, x, y, z };
    }

    public static async Task ProvePlayerViewNoticesAsync(HeadlessPlayer observer, HeadlessPlayer walker)
    {
        // 1. Initial spawn of walker in observer's view: must emit ZERO "with new View ID ... jacked in" broadcast chat!
        var firstView = await observer.WaitForViewNamedAsync(walker.Handle);
        await Task.Delay(250);
        var spawnRpcs = observer.World.RpcSnapshot();
        Check.That(!spawnRpcs.Any(r => IsPlayerViewDebugNotice(r.Bytes)),
            "Player entering view must not emit 'with new View ID ... jacked in' chat broadcast");

        // 2. Walker moves 120 m away (beyond 50 m player view radius) -> view deleted with ZERO "jacked out!" modal!
        int deleteRpcCursor = observer.World.RpcSnapshot().Count;
        int deleteViewCursor = observer.World.ViewSnapshot().Count;
        await HelperMovePlayerViewAsync(walker, 29000f, 495f, 2300f, "leave-range");
        var deletePattern = BytePattern.Parse($"01 00 01 01 00 {Le(firstView.ViewId)}");
        await observer.WaitUntilAsync(() => observer.World.ViewSnapshot().Skip(deleteViewCursor).Any(deletePattern.Occurs),
            $"Observer deletes {walker.Handle} view {firstView.ViewId} after leaving range", TimeSpan.FromSeconds(10));
        await Task.Delay(250);
        var deleteRpcs = observer.World.RpcSnapshot().Skip(deleteRpcCursor).ToArray();
        Check.That(!deleteRpcs.Any(r => IsPlayerViewDebugNotice(r.Bytes)),
            "Player leaving view range must not emit 'with View ID ... jacked out!' modal");

        // 3. Walker returns next to observer -> respawns in view with ZERO "with new View ID ... jacked in" broadcast!
        int respawnRpcCursor = observer.World.RpcSnapshot().Count;
        int creationsBeforeRespawn = observer.World.CreationSnapshot().Count;
        await HelperMovePlayerViewAsync(walker, 17120f, 495f, 2300f, "return-range");
        await observer.WaitUntilAsync(() =>
                observer.World.CreationSnapshot().Skip(creationsBeforeRespawn).Any(c => c.Name == walker.Handle),
            $"Observer respawns {walker.Handle} view upon return", TimeSpan.FromSeconds(10));
        await Task.Delay(250);
        var respawnRpcs = observer.World.RpcSnapshot().Skip(respawnRpcCursor).ToArray();
        Check.That(!respawnRpcs.Any(r => IsPlayerViewDebugNotice(r.Bytes)),
            "Player re-entering view must not emit 'with new View ID ... jacked in' broadcast");
        Check.Equal(0, observer.World.Problems.Count, "Observer framing clean");
        Check.Equal(0, walker.World.Problems.Count, "Walker framing clean");
    }

    private static async Task PlayerViewNotices(ScenarioContext context)
    {
        var observer = await context.AddPlayerAsync(new CharacterSeed("ViewObsQA")
        {
            X = 17000, Y = 495, Z = 2300,
            OwnedLoadedAbilities = new[] { ((ushort)2, (ushort)1) }
        });
        var walker = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = 17120, Y = 495, Z = 2300,
            OwnedLoadedAbilities = new[] { ((ushort)2, (ushort)1) }
        });
        await observer.EnterWorldAsync();
        await walker.EnterWorldAsync();
        await ProvePlayerViewNoticesAsync(observer, walker);
    }
}
