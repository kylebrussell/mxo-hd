namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task<object> ProbeStancePairedEmoteAsync(HeadlessPlayer actor, string targetHandle, bool standFirst)
    {
        var target = await actor.WaitForViewNamedAsync(targetHandle);
        if (standFirst)
        {
            actor.SendRpc("33 0a");
            await actor.WaitForViewUpdateAsync(2, "03 28 ?? 40 00 00 00 10");
        }

        actor.SkipReceived();
        actor.SendRpc(EmoteRecord(Hug, HandleBytes(target)));
        if (!standFirst)
        {
            // Sitting requester must be refused with ResultCannotPerform (0x04) and send no 31 to target.
            await actor.WaitForRpcAsync($"32 04 {HugId} {HandleOf(target)} 00 00 00 00 01");
            return new { actor = actor.Handle, stood = false, refusedCannotPerform = true };
        }

        await actor.WaitForViewUpdateAsync(2, $"01 28 ?? 01 00 25 c9 00 00 10 {HandleOf(target)}");
        return new { actor = actor.Handle, stood = true, hugRequested = true };
    }

    public static async Task ProveStanceEmoteParityAsync(HeadlessPlayer owner, HeadlessPlayer sitter, HeadlessPlayer dancer)
    {
        // 1. Owner entered AFTER sitter (/sit) and dancer (/dance3) were already in stance ->
        //    owner must receive both creation records AND late-join stance view updates immediately.
        var sitterView = await owner.WaitForViewNamedAsync(sitter.Handle);
        var dancerView = await owner.WaitForViewNamedAsync(dancer.Handle);
        await owner.WaitForViewUpdateAsync(sitterView.ViewId, "01 2a ?? 40 0a 00 00 10 00");
        await owner.WaitForViewUpdateAsync(dancerView.ViewId, "01 2a ?? 40 13 00 00 10 00");

        // 2. While sitter is sitting, paired /hug in either direction is refused (32 04) with zero 31 popups.
        int ownerRequestsBefore = owner.Received("31").Count;
        int sitterRequestsBefore = sitter.Received("31").Count;
        owner.SkipReceived();
        owner.SendRpc(EmoteRecord(Hug, HandleBytes(sitterView)));
        await owner.WaitForRpcAsync($"32 04 {HugId} {HandleOf(sitterView)} 00 00 00 00 01");
        await ProbeStancePairedEmoteAsync(sitter, owner.Handle, standFirst: false);
        Check.Equal(ownerRequestsBefore, owner.Received("31").Count, "Sitting requester sends no 31 popup to owner");
        Check.Equal(sitterRequestsBefore, sitter.Received("31").Count, "Sitting target receives no 31 popup");

        // 3. Stealth stance spoof (34 09) from dancer is ignored (no 40 09 update emitted).
        static bool IsSpoofUpdate(byte[] update, ushort viewId) =>
            update.Length >= 8 && BitConverter.ToUInt16(update, 0) == viewId &&
            update[3] == 0x2a && update[5] == 0x40 && update[6] == 0x09;
        int dancerSpoofBefore = owner.World.ViewSnapshot().Count(u => IsSpoofUpdate(u, dancerView.ViewId));
        dancer.SendRpc("34 09");
        await Task.Delay(300);
        int dancerSpoofAfter = owner.World.ViewSnapshot().Count(u => IsSpoofUpdate(u, dancerView.ViewId));
        Check.Equal(dancerSpoofBefore, dancerSpoofAfter, "Client cannot spoof Sneak stance via RPC 34");

        // 4. Sitter stands (33 0a) and asks owner for /hug -> owner sees standing update + receives 31, accepts -> 32 01.
        owner.SkipReceived();
        await ProbeStancePairedEmoteAsync(sitter, owner.Handle, standFirst: true);
        await owner.WaitForViewUpdateAsync(sitterView.ViewId, "03 2a ?? 40 00 00 00 10 00");
        await owner.WaitForRpcAsync($"31 {HugId} {HandleOf(sitterView)}");
        owner.SendRpc($"32 01 {HugId} {HandleOf(sitterView)} 00 00 00 00 00");
        await sitter.WaitForRpcAsync($"32 01 {HugId}");
    }

    private static async Task StanceEmoteParity(ScenarioContext context)
    {
        var sitter = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120 });
        var dancer = await context.AddPlayerAsync(new CharacterSeed("QAOther") { Z = 2420 });
        await sitter.EnterWorldAsync();
        await dancer.EnterWorldAsync();

        // Put both helpers into stances BEFORE the observer enters the world.
        sitter.SendRpc("34 0a");
        await sitter.WaitForViewUpdateAsync(2, "03 28 ?? 40 0a 00 00 10");
        dancer.SendRpc("34 13");
        await dancer.WaitForViewUpdateAsync(2, "01 28 ?? 40 13 00 00 10");

        var owner = await context.AddPlayerAsync(new CharacterSeed("StanceLateViewer"));
        await owner.EnterWorldAsync();
        await ProveStanceEmoteParityAsync(owner, sitter, dancer);
    }
}
