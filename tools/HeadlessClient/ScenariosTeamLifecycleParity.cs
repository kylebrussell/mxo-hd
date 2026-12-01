namespace HeadlessClient;

public static partial class Scenarios
{
    internal static async Task TeamLifecycleParity(ScenarioContext context)
    {
        HeadlessPlayer[] players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("Alpha") { X = 17000, Y = 495, Z = 2300 },
            new CharacterSeed("Bravo") { X = 17120, Y = 495, Z = 2300 },
            new CharacterSeed("Charlie") { X = 17240, Y = 495, Z = 2300 },
            new CharacterSeed("Delta") { X = 17360, Y = 495, Z = 2300 });
        await ProveTeamLifecycleParityAsync(players[0], players[1], players[2], players[3]);
    }

    /// <summary>
    /// End-to-end Mission Team lifecycle proof shared by HeadlessClient and NativeQa bootstrap checks:
    /// 4-member team -> non-leader refusal unlocks input -> leader leave sends 75 03 promotion + updates Team Chat ->
    /// new leader boots member (3->2) + stale boot unlocks input -> teammate leave (2->1) auto-disbands with 77 03 ->
    /// re-form 2-member team + leader boot (2->1) auto-disbands with 77 03 -> self-leave (71 03) on 3-member team ->
    /// leader leave (2->1) auto-disbands with 77 03 (no spurious 75 03).
    /// </summary>
    public static async Task ProveTeamLifecycleParityAsync(
        HeadlessPlayer subject,
        HeadlessPlayer friend,
        HeadlessPlayer other,
        HeadlessPlayer far)
    {
        static int CountSince(HeadlessPlayer p, int start, string hexPrefix)
        {
            byte[] pat = WireFormat.FromHex(hexPrefix);
            return p.World.RpcSnapshot().Skip(start)
                .Count(r => r.Bytes.Length >= pat.Length && r.Bytes.AsSpan(0, pat.Length).SequenceEqual(pat));
        }

        static async Task<RpcRecord> WaitSinceAsync(HeadlessPlayer p, int start, string hexPrefix, string what)
        {
            byte[] pat = WireFormat.FromHex(hexPrefix);
            RpcRecord? hit = null;
            await p.WaitUntilAsync(() =>
            {
                hit = p.World.RpcSnapshot().Skip(start)
                    .FirstOrDefault(r => r.Bytes.Length >= pat.Length && r.Bytes.AsSpan(0, pat.Length).SequenceEqual(pat));
                return hit != null;
            }, what, TimeSpan.FromSeconds(8));
            return hit!;
        }

        static async Task WaitTextSinceAsync(HeadlessPlayer p, int start, string text)
        {
            await p.WaitUntilAsync(() =>
                p.World.RpcSnapshot().Skip(start).Any(r => Contains(r.Bytes, text)),
                $"text '{text}' for {p.Handle}", TimeSpan.FromSeconds(8));
        }

        static async Task InviteAndJoinAsync(HeadlessPlayer leader, HeadlessPlayer invitee, params HeadlessPlayer[] existingOthers)
        {
            int invStart = invitee.World.RpcSnapshot().Count;
            int leaderStart = leader.World.RpcSnapshot().Count;
            int[] otherStarts = existingOthers.Select(o => o.World.RpcSnapshot().Count).ToArray();

            leader.SendRpc(GroupInvite(Team, invitee.Handle, ""));
            await WaitSinceAsync(invitee, invStart, "80 8f 0c 00", $"{invitee.Handle} receives team invite");
            invitee.SendRpc(InviteAnswer(Team, 0, leader.Handle));
            await WaitSinceAsync(invitee, invStart, "80 8e", $"{invitee.Handle} receives 80 8e TeamInfo");
            await WaitSinceAsync(leader, leaderStart, $"70 03 {Le(invitee.CharId)}", $"{leader.Handle} sees {invitee.Handle} join");
            for (int i = 0; i < existingOthers.Length; i++)
                await WaitSinceAsync(existingOthers[i], otherStarts[i], $"70 03 {Le(invitee.CharId)}",
                    $"{existingOthers[i].Handle} sees {invitee.Handle} join");
        }

        // 1. Form 4-member team: friend (leader) -> subject -> other -> far.
        await InviteAndJoinAsync(friend, subject);
        await InviteAndJoinAsync(friend, other, subject);
        await InviteAndJoinAsync(friend, far, subject, other);

        // Team chat works across all four members.
        int fChat0 = friend.World.RpcSnapshot().Count, oChat0 = other.World.RpcSnapshot().Count, farChat0 = far.World.RpcSnapshot().Count;
        subject.SendChat("tl-step1-all-four", ChatTeam);
        await WaitTextSinceAsync(friend, fChat0, "tl-step1-all-four");
        await WaitTextSinceAsync(other, oChat0, "tl-step1-all-four");
        await WaitTextSinceAsync(far, farChat0, "tl-step1-all-four");

        // Non-leader boot & promote refuse with 6f 03 TeamNotTeamLeader AND release the UI input lock (72 03 00000000).
        int sRef0 = subject.World.RpcSnapshot().Count;
        subject.SendRpc(GroupMemberRecord(0x72, Team, far.CharId));
        await WaitSinceAsync(subject, sRef0, "72 03 00 00 00 00", "non-leader boot unlocks input");
        await WaitSinceAsync(subject, sRef0, $"6f 03 08 00 {Le(0x0d000039u)}", "non-leader boot gets TeamNotTeamLeader");

        int sRef1 = subject.World.RpcSnapshot().Count;
        subject.SendRpc(GroupMemberRecord(0x75, Team, other.CharId));
        await WaitSinceAsync(subject, sRef1, "72 03 00 00 00 00", "non-leader promote unlocks input");
        await WaitSinceAsync(subject, sRef1, $"6f 03 08 00 {Le(0x0d000039u)}", "non-leader promote gets TeamNotTeamLeader");

        // 2. Leader (friend) leaves -> remaining 3 get 72 03 <friend> AND 75 03 <subject>; self-leaver gets 77 03 (no 72 03 <self>).
        int fL1 = friend.World.RpcSnapshot().Count, sL1 = subject.World.RpcSnapshot().Count;
        int oL1 = other.World.RpcSnapshot().Count, farL1 = far.World.RpcSnapshot().Count;
        friend.SendRpc("71 03");
        await WaitSinceAsync(friend, fL1, "77 03", "leaving leader gets 77 03");
        await WaitSinceAsync(subject, sL1, $"72 03 {Le(friend.CharId)}", "subject sees leader leave");
        await WaitSinceAsync(subject, sL1, $"75 03 {Le(subject.CharId)}", "subject promoted to leader");
        await WaitSinceAsync(other, oL1, $"72 03 {Le(friend.CharId)}", "other sees leader leave");
        await WaitSinceAsync(other, oL1, $"75 03 {Le(subject.CharId)}", "other sees subject promoted");
        await WaitSinceAsync(far, farL1, $"72 03 {Le(friend.CharId)}", "far sees leader leave");
        await WaitSinceAsync(far, farL1, $"75 03 {Le(subject.CharId)}", "far sees subject promoted");
        await Task.Delay(150);
        Check.Equal(0, CountSince(friend, fL1, $"72 03 {Le(friend.CharId)}"), "self-leaver must not get 72 03 <self> (duplicates stock disband line)");
        Check.Equal(0, CountSince(subject, sL1, "77 03"), "3-member team must not disband when leader leaves");

        // Team chat after leader leave: reaches remaining 3, excludes & refuses departed friend.
        int fC2 = friend.World.RpcSnapshot().Count, oC2 = other.World.RpcSnapshot().Count, farC2 = far.World.RpcSnapshot().Count;
        subject.SendChat("tl-step2-after-leader-leave", ChatTeam);
        await WaitTextSinceAsync(other, oC2, "tl-step2-after-leader-leave");
        await WaitTextSinceAsync(far, farC2, "tl-step2-after-leader-leave");
        friend.SendChat("tl-step2-ex-leader", ChatTeam);
        await WaitTextSinceAsync(friend, fC2, "not on a mission team");
        await Task.Delay(150);
        Check.Equal(0, friend.World.RpcSnapshot().Skip(fC2).Count(r => Contains(r.Bytes, "tl-step2-after-leader-leave")),
            "departed leader must not receive team chat");

        // 3. New leader (subject) boots far (3 -> 2): all 3 hear 72 03 <far>, no 77 03, team chat updates.
        int sB1 = subject.World.RpcSnapshot().Count, oB1 = other.World.RpcSnapshot().Count, farB1 = far.World.RpcSnapshot().Count;
        subject.SendRpc(GroupMemberRecord(0x72, Team, far.CharId));
        await WaitSinceAsync(subject, sB1, $"72 03 {Le(far.CharId)}", "leader sees boot 72 03");
        await WaitSinceAsync(other, oB1, $"72 03 {Le(far.CharId)}", "remaining member sees boot 72 03");
        await WaitSinceAsync(far, farB1, $"72 03 {Le(far.CharId)}", "booted member receives 72 03 <self>");
        await Task.Delay(150);
        Check.Equal(0, CountSince(subject, sB1, "77 03"), "2-member team must not disband after 3->2 boot");
        Check.Equal(0, CountSince(far, farB1, "77 03"), "booted member gets 72 03, not extra 77 03");

        // Stale boot against already-removed member releases UI input lock cleanly.
        int sStale = subject.World.RpcSnapshot().Count;
        subject.SendRpc(GroupMemberRecord(0x72, Team, far.CharId));
        await WaitSinceAsync(subject, sStale, "72 03 00 00 00 00", "stale boot unlocks input");

        // Team chat after 3->2 boot: subject <-> other works; far is refused and excluded.
        int sC3 = subject.World.RpcSnapshot().Count, oC3 = other.World.RpcSnapshot().Count, farC3 = far.World.RpcSnapshot().Count;
        subject.SendChat("tl-step3-two-left", ChatTeam);
        await WaitTextSinceAsync(other, oC3, "tl-step3-two-left");
        other.SendChat("tl-step3-reply", ChatTeam);
        await WaitTextSinceAsync(subject, sC3, "tl-step3-reply");
        far.SendChat("tl-step3-booted-chat", ChatTeam);
        await WaitTextSinceAsync(far, farC3, "not on a mission team");
        await Task.Delay(150);
        Check.Equal(0, far.World.RpcSnapshot().Skip(farC3).Count(r => Contains(r.Bytes, "tl-step3-two-left")),
            "booted member must not receive team chat");

        // 4. Teammate (other) leaves 2-member team (2 -> 1): subject gets 72 03 <other> AND 77 03 auto-disband; leaver gets 77 03 only!
        int sL2 = subject.World.RpcSnapshot().Count, oL2 = other.World.RpcSnapshot().Count;
        other.SendRpc("71 03");
        await WaitSinceAsync(other, oL2, "77 03", "leaving teammate gets 77 03");
        await WaitSinceAsync(subject, sL2, $"72 03 {Le(other.CharId)}", "survivor sees teammate leave");
        await WaitSinceAsync(subject, sL2, "77 03", "survivor receives 77 03 auto-disband on 2->1 leave");
        await Task.Delay(150);
        Check.Equal(0, CountSince(other, oL2, $"72 03 {Le(other.CharId)}"), "2->1 self-leaver must not get 72 03 <self>");

        int sC4 = subject.World.RpcSnapshot().Count, oC4 = other.World.RpcSnapshot().Count;
        subject.SendChat("tl-step4-after-leave-disband", ChatTeam);
        await WaitTextSinceAsync(subject, sC4, "not on a mission team");
        other.SendChat("tl-step4-other-after-leave", ChatTeam);
        await WaitTextSinceAsync(other, oC4, "not on a mission team");

        // 5. Re-form 2-member team (friend invites subject, promotes subject), then subject boots friend (2 -> 1 kick auto-disband!).
        await InviteAndJoinAsync(friend, subject);
        int sP1 = subject.World.RpcSnapshot().Count, fP1 = friend.World.RpcSnapshot().Count;
        friend.SendRpc(GroupMemberRecord(0x75, Team, subject.CharId));
        await WaitSinceAsync(subject, sP1, $"75 03 {Le(subject.CharId)}", "subject promoted on reformed team");
        await WaitSinceAsync(friend, fP1, $"75 03 {Le(subject.CharId)}", "friend sees subject promoted");

        int sB2 = subject.World.RpcSnapshot().Count, fB2 = friend.World.RpcSnapshot().Count;
        subject.SendRpc(GroupMemberRecord(0x72, Team, friend.CharId));
        await WaitSinceAsync(friend, fB2, $"72 03 {Le(friend.CharId)}", "booted friend gets 72 03 <self>");
        await WaitSinceAsync(subject, sB2, $"72 03 {Le(friend.CharId)}", "leader sees 72 03 <friend>");
        await WaitSinceAsync(subject, sB2, "77 03", "leader receives 77 03 auto-disband on 2->1 boot");

        int sC5 = subject.World.RpcSnapshot().Count, fC5 = friend.World.RpcSnapshot().Count;
        subject.SendChat("tl-step5-after-boot-disband", ChatTeam);
        await WaitTextSinceAsync(subject, sC5, "not on a mission team");
        friend.SendChat("tl-step5-friend-after-boot", ChatTeam);
        await WaitTextSinceAsync(friend, fC5, "not on a mission team");

        // 6. Re-form 3-member team (friend leader, subject, other); subject self-leaves (3->2), then friend (leader) leaves (2->1 auto-disband without spurious 75 03).
        await InviteAndJoinAsync(friend, subject);
        await InviteAndJoinAsync(friend, other, subject);
        int sSelf = subject.World.RpcSnapshot().Count, fSelf = friend.World.RpcSnapshot().Count, oSelf = other.World.RpcSnapshot().Count;
        subject.SendRpc("71 03");
        await WaitSinceAsync(subject, sSelf, "77 03", "self-leaver gets 77 03");
        await WaitSinceAsync(friend, fSelf, $"72 03 {Le(subject.CharId)}", "friend sees subject self-leave");
        await WaitSinceAsync(other, oSelf, $"72 03 {Le(subject.CharId)}", "other sees subject self-leave");
        await Task.Delay(150);
        Check.Equal(0, CountSince(subject, sSelf, $"72 03 {Le(subject.CharId)}"), "3->2 self-leaver must not get 72 03 <self>");
        int oC6 = other.World.RpcSnapshot().Count;
        friend.SendChat("tl-step6-two-remain", ChatTeam);
        await WaitTextSinceAsync(other, oC6, "tl-step6-two-remain");

        int oDis = other.World.RpcSnapshot().Count, fDis = friend.World.RpcSnapshot().Count;
        friend.SendRpc("71 03");
        await WaitSinceAsync(friend, fDis, "77 03", "2-member leader gets 77 03");
        await WaitSinceAsync(other, oDis, $"72 03 {Le(friend.CharId)}", "last survivor sees leader leave");
        await WaitSinceAsync(other, oDis, "77 03", "last survivor gets 77 03 auto-disband");
        await Task.Delay(150);
        Check.Equal(0, CountSince(friend, fDis, $"72 03 {Le(friend.CharId)}"), "2->1 leader self-leaver must not get 72 03 <self>");
        Check.Equal(0, CountSince(other, oDis, "75 03"), "2->1 leader leave must auto-disband cleanly without spurious 75 03");
        int oC7 = other.World.RpcSnapshot().Count;
        other.SendChat("tl-step6-after-disband", ChatTeam);
        await WaitTextSinceAsync(other, oC7, "not on a mission team");

        Check.Equal(0,
            subject.World.Problems.Count + friend.World.Problems.Count + other.World.Problems.Count + far.World.Problems.Count,
            "Mission Team lifecycle packets decode cleanly");
    }
}
