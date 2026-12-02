namespace HeadlessClient;

public static partial class Scenarios
{
    private const string JackoutStartRpcPattern = "2e 07 00 00 00 00 00 00 00 00 00 00 00 23 00 00 2e";
    private const string JackoutCancelRpcPattern = "2e 07 00 00 00 00 00 00 00 00 00 00 00 25 00 00 2e";
    private const string JackoutStartOwnViewPattern = "03 28 ?? c0 00 74 00 10";
    private const string JackoutCancelOwnViewPattern = "02 80 80 80 80 80 80 10 00";
    private const string JackoutWatcherAnimPattern = "01 2a ?? c0 00 74 00 10 00";

    private static byte[] MovePacket(float x, float y, float z) =>
        WireFormat.FromHex("02 00 01 08")
            .Concat(BitConverter.GetBytes(x))
            .Concat(BitConverter.GetBytes(y))
            .Concat(BitConverter.GetBytes(z))
            .ToArray();

    public static async Task<object> ObserveWatcherJackoutStartAsync(HeadlessPlayer watcher, string actorHandle)
    {
        var actorView = await watcher.WaitForViewNamedAsync(actorHandle);
        byte[] anim = await watcher.WaitForViewUpdateAsync(actorView.ViewId, JackoutWatcherAnimPattern);
        return new { watcher = watcher.Handle, actor = actorHandle, viewId = actorView.ViewId, length = anim.Length };
    }

    public static async Task<object> TriggerHelperJackoutAsync(HeadlessPlayer actor, bool cancelByMoving)
    {
        if (!cancelByMoving)
        {
            actor.SkipReceived();
            actor.SendRpc("80 fc 02");
            byte[] ownView = await actor.WaitForViewUpdateAsync(2, JackoutStartOwnViewPattern);
            var notice = await actor.WaitForRpcAsync(JackoutStartRpcPattern);
            Check.Equal(34, ownView.Length, "Emergency jackout start own-view is exact 34-byte retail record");
            Check.Equal(36, notice.Bytes.Length, "Emergency jackout start 2e 07 notice is exact 36-byte retail record");
            return new { actor = actor.Handle, started = true, ownViewLength = ownView.Length };
        }

        actor.SkipReceived();
        actor.World.SendViewList(MovePacket(17160f, 495f, 2300f));
        byte[] cancelView = await actor.WaitForViewUpdateAsync(2, JackoutCancelOwnViewPattern);
        var cancelNotice = await actor.WaitForRpcAsync(JackoutCancelRpcPattern);
        Check.Equal(11, cancelView.Length, "Emergency jackout cancel own-view is exact 11-byte retail record");
        Check.Equal(36, cancelNotice.Bytes.Length, "Emergency jackout cancel 2e 07 notice is exact 36-byte retail record");
        return new { actor = actor.Handle, cancelled = true, cancelViewLength = cancelView.Length };
    }

    public static async Task ProveEmergencyJackoutParityAsync(HeadlessPlayer owner, HeadlessPlayer observer)
    {
        var ownerView = await observer.WaitForViewNamedAsync(owner.Handle);
        // Let owner's initial spawn views (observer + Mara Central statics) flush past FlushIntervalMs (50 ms)
        // so the 34-byte emergency jackout own-view update is not coalesced into the startup creation list.
        await owner.WaitForViewNamedAsync(observer.Handle);
        await owner.WaitUntilAsync(() => owner.ViewsOfGoid(592).Count > 0 && owner.ViewsOfGoid(6520).Count > 0,
            "Mara Central static views on owner", TimeSpan.FromSeconds(10));
        await Task.Delay(100);

        // 1. Start emergency jackout (80 fc 02) -> exact 34-byte own-view (AbandonedState=1),
        //    exact 36-byte 2e 07 (0x2e000023), and watcher kneel animation (01 2a .. c0 00 74 00 10 00).
        owner.SkipReceived();
        observer.SkipReceived();
        owner.SendRpc("80 fc 02");

        byte[] ownStart = await owner.WaitForViewUpdateAsync(2, JackoutStartOwnViewPattern);
        Check.Equal(34, ownStart.Length, "Own jackout start record matches 34-byte retail capture");
        Check.Equal((byte)0x10, ownStart[32], "Own jackout start sets AbandonedState mask");
        Check.Equal((byte)0x01, ownStart[33], "Own jackout start sets AbandonedState = 1");

        var startRpc = await owner.WaitForRpcAsync(JackoutStartRpcPattern);
        Check.Equal(36, startRpc.Bytes.Length, "Own jackout start 2e 07 notice is 36 bytes");

        byte[] watcherAnim = await observer.WaitForViewUpdateAsync(ownerView.ViewId, JackoutWatcherAnimPattern);
        Check.Equal(23, watcherAnim.Length, "Watcher jackout animation is 23 bytes (viewId + 21-byte payload)");

        // 2. Duplicate 80 fc 02 while already jacking out must be ignored (no duplicate notice or watcher animation).
        int noticesBefore = owner.Received(JackoutStartRpcPattern).Count;
        int watcherCountBefore = observer.World.ViewSnapshot().Count(u =>
            u.Length >= 11 && BitConverter.ToUInt16(u, 0) == ownerView.ViewId &&
            u[3] == 0x2a && u[5] == 0xc0 && u[7] == 0x74);
        owner.SendRpc("80 fc 02");
        await Task.Delay(300);
        Check.Equal(noticesBefore, owner.Received(JackoutStartRpcPattern).Count, "Duplicate 80 fc 02 emits no extra countdown notice");
        int watcherCountAfter = observer.World.ViewSnapshot().Count(u =>
            u.Length >= 11 && BitConverter.ToUInt16(u, 0) == ownerView.ViewId &&
            u[3] == 0x2a && u[5] == 0xc0 && u[7] == 0x74);
        Check.Equal(watcherCountBefore, watcherCountAfter, "Duplicate 80 fc 02 emits no extra watcher animation");

        // 3. Moving cancels emergency jackout -> exact 11-byte AbandonedState=0 + 36-byte 0x2e000025 notice.
        owner.SkipReceived();
        owner.World.SendViewList(MovePacket(17060f, 495f, 2300f));
        byte[] ownCancel = await owner.WaitForViewUpdateAsync(2, JackoutCancelOwnViewPattern);
        Check.Equal(11, ownCancel.Length, "Own jackout cancel record matches 11-byte retail capture");
        var cancelRpc = await owner.WaitForRpcAsync(JackoutCancelRpcPattern);
        Check.Equal(36, cancelRpc.Bytes.Length, "Own jackout cancel 2e 07 notice is 36 bytes");

        // 4. Starting again works (proves server cleared isJackoutInProgress) and moving back cancels cleanly.
        owner.SkipReceived();
        owner.SendRpc("80 fc 02");
        await owner.WaitForViewUpdateAsync(2, JackoutStartOwnViewPattern);
        await owner.WaitForRpcAsync(JackoutStartRpcPattern);

        owner.SkipReceived();
        owner.World.SendViewList(MovePacket(17000f, 495f, 2300f));
        await owner.WaitForViewUpdateAsync(2, JackoutCancelOwnViewPattern);
        await owner.WaitForRpcAsync(JackoutCancelRpcPattern);

        Check.Equal(0, owner.World.Problems.Count, "Owner world framing clean");
        Check.Equal(0, observer.World.Problems.Count, "Observer world framing clean");
    }

    private static async Task EmergencyJackoutParity(ScenarioContext context)
    {
        var observer = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("JackoutOwner") { X = 17000 });
        await observer.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveEmergencyJackoutParityAsync(owner, observer);
    }
}
