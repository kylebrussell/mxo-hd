using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    internal static async Task TeamInviteRefusalBusy(ScenarioContext context)
    {
        HeadlessPlayer[] players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("CsrInviter") { X = 17000, Y = 495, Z = 2300, Info = 500 },
            new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 },
            new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420, Info = 500 },
            new CharacterSeed("QAFar") { X = 17120, Y = 495, Z = 2420, Info = 500 });
        await ProveTeamInviteRefusalBusyAsync(players[0], players[1], players[2], players[3]);
    }

    /// <summary>
    /// End-to-end proof of Mission Team invite refusal, busy states, and ignore parity against client.dll 0x62212350:
    /// 1) Target already on another multi-member team -> 6f 03 0x0d000030 ("%s is already a member of another mission team."), no phantom 80 8d.
    /// 2) Target already considering another invite -> 6f 03 0x0d00002f ("%s is considering joining another team already."), no phantom 80 8d.
    /// 3) Target busy trading -> 6f 03 0x0d000038 ("%s is not allowed to join mission teams.") + notice, no phantom 80 8d; mid-flight trade also blocks accept.
    /// 4) Ignored inviter -> 6f 03 0x0d00002e ("%s has declined to join the mission team."), zero 80 8f on ignorer, no phantom 80 8d;
    ///    ignoring while a Team invite is pending cancels it with 6f 03 0x0d00002e; clean re-invite succeeds after unignore.
    /// </summary>
    public static async Task ProveTeamInviteRefusalBusyAsync(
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

        static byte[] BuildIgnoreRpc(byte subOpcode, string target)
        {
            byte[] name = Encoding.ASCII.GetBytes(target);
            var bytes = new List<byte> { 0x80, subOpcode, 0x04, 0x00 };
            bytes.AddRange(BitConverter.GetBytes((ushort)(name.Length + 1)));
            bytes.AddRange(name);
            bytes.Add(0);
            return bytes.ToArray();
        }

        // 1. other & far form a 2-member team; subject invites other -> 6f 03 TeamCurrentMember (0x0d000030), zero 80 8d / 80 8f.
        int farS0 = far.World.RpcSnapshot().Count;
        other.SendRpc(GroupInvite(Team, far.Handle, ""));
        await WaitSinceAsync(far, farS0, "80 8f 0c 00", "far receives other's invite");
        far.SendRpc(InviteAnswer(Team, 0, other.Handle));
        await WaitSinceAsync(far, farS0, "80 8e", "far joins other's team");

        int s1 = subject.World.RpcSnapshot().Count, o1 = other.World.RpcSnapshot().Count;
        subject.SendRpc(GroupInvite(Team, other.Handle, ""));
        await WaitSinceAsync(subject, s1, $"6f 03 08 00 {Le(0x0d000030u)}", "already on another team returns TeamCurrentMember");
        await Task.Delay(150);
        Check.Equal(0, CountSince(subject, s1, "80 8d"), "refused already-on-team invite must not create phantom 80 8d");
        Check.Equal(0, CountSince(other, o1, "80 8f"), "already-teamed target must not receive 80 8f");

        // 2. other holds a pending invite to friend; subject invites friend -> 6f 03 TeamPreviousRequestInProgress (0x0d00002f), zero 80 8d.
        int f2 = friend.World.RpcSnapshot().Count;
        other.SendRpc(GroupInvite(Team, friend.Handle, ""));
        await WaitSinceAsync(friend, f2, "80 8f 0c 00", "friend receives pending invite from other");

        int s2 = subject.World.RpcSnapshot().Count, f2b = friend.World.RpcSnapshot().Count;
        subject.SendRpc(GroupInvite(Team, friend.Handle, ""));
        await WaitSinceAsync(subject, s2, $"6f 03 08 00 {Le(0x0d00002fu)}", "busy pending invite returns TeamPreviousRequestInProgress");
        await Task.Delay(150);
        Check.Equal(0, CountSince(subject, s2, "80 8d"), "refused pending-invite must not create phantom 80 8d");
        Check.Equal(0, CountSince(friend, f2b, "80 8f"), "second invite must not overwrite pending 80 8f");

        // friend declines other's pending invite and other disbands their 2-person team cleanly.
        int oDecl = other.World.RpcSnapshot().Count;
        friend.SendRpc(InviteAnswer(Team, 0x0d00002eu, other.Handle));
        await WaitSinceAsync(other, oDecl, $"6f 03 08 00 {Le(0x0d00002eu)}", "other receives friend decline");
        int farDis = far.World.RpcSnapshot().Count;
        other.SendRpc("77 03");
        await WaitSinceAsync(far, farDis, "77 03", "other disbands team");

        // 3. friend opens a Secure Trade with other -> subject invites friend -> 6f 03 TeamNotAllowed (0x0d000038) + notice, zero 80 8d.
        int oTr = other.World.RpcSnapshot().Count;
        await HelperOpenTradeAsync(friend, other.Handle, 50u);
        await WaitSinceAsync(other, oTr, "81 84", "other sees trade open");

        int s3 = subject.World.RpcSnapshot().Count, f3 = friend.World.RpcSnapshot().Count;
        subject.SendRpc(GroupInvite(Team, friend.Handle, ""));
        await WaitSinceAsync(subject, s3, $"6f 03 08 00 {Le(0x0d000038u)}", "trading target returns TeamNotAllowed (0x0d000038)");
        await WaitTextSinceAsync(subject, s3, "busy trading and cannot accept a mission team invitation");
        await Task.Delay(150);
        Check.Equal(0, CountSince(subject, s3, "80 8d"), "refused trading-target invite must not create phantom 80 8d");
        Check.Equal(0, CountSince(friend, f3, "80 8f"), "trading target must not receive 80 8f");

        int oTrEnd = other.World.RpcSnapshot().Count;
        await HelperCancelTradeAsync(friend);
        await WaitSinceAsync(other, oTrEnd, "81 87", "trade cancelled");

        // Mid-flight trade blocks Team Invite accept cleanly (6f 03 TeamNotAllowed + notice, no 80 8e).
        int fMid = friend.World.RpcSnapshot().Count;
        subject.SendRpc(GroupInvite(Team, friend.Handle, ""));
        await WaitSinceAsync(friend, fMid, "80 8f 0c 00", "friend receives invite before trade");

        int oMidTr = other.World.RpcSnapshot().Count;
        await HelperOpenTradeAsync(friend, other.Handle, 50u);
        await WaitSinceAsync(other, oMidTr, "81 84", "mid-flight trade opened");

        int sMidAcc = subject.World.RpcSnapshot().Count, fMidAcc = friend.World.RpcSnapshot().Count;
        friend.SendRpc(InviteAnswer(Team, 0, subject.Handle));
        await WaitSinceAsync(subject, sMidAcc, $"6f 03 08 00 {Le(0x0d000038u)}", "mid-flight trade accept sends TeamNotAllowed to inviter");
        await WaitTextSinceAsync(friend, fMidAcc, "You cannot join a mission team while trading.");
        await Task.Delay(150);
        Check.Equal(0, CountSince(friend, fMidAcc, "80 8e"), "mid-flight trading accept must not join team");

        int oMidEnd = other.World.RpcSnapshot().Count;
        await HelperCancelTradeAsync(friend);
        await WaitSinceAsync(other, oMidEnd, "81 87", "mid-flight trade cancelled");
        // Clean up subject's solo team created by the valid mid-flight invite.
        subject.SendRpc("77 03");
        await Task.Delay(150);

        // 4. Ignore blocks Team Invite (6f 03 TeamInviteDeclined 0x0d00002e, zero 80 8f, zero 80 8d) AND /ignore cancels pending Team invite!
        int fIg = friend.World.RpcSnapshot().Count;
        friend.SendRpc(BuildIgnoreRpc(0xe0, subject.Handle));
        await WaitSinceAsync(friend, fIg, "80 e1", "friend ignores subject");

        int s4 = subject.World.RpcSnapshot().Count, f4 = friend.World.RpcSnapshot().Count;
        subject.SendRpc(GroupInvite(Team, friend.Handle, ""));
        await WaitSinceAsync(subject, s4, $"6f 03 08 00 {Le(0x0d00002eu)}", "ignored inviter gets TeamInviteDeclined");
        await Task.Delay(150);
        Check.Equal(0, CountSince(subject, s4, "80 8d"), "ignored invite must not create phantom 80 8d");
        Check.Equal(0, CountSince(friend, f4, "80 8f"), "ignorer must not receive 80 8f");

        int fUnig = friend.World.RpcSnapshot().Count;
        friend.SendRpc(BuildIgnoreRpc(0xe2, subject.Handle));
        await WaitSinceAsync(friend, fUnig, "80 e3", "friend unignores subject");

        // friend invites subject, then subject ignores friend -> pending Team invite cancelled immediately (6f 03 0x0d00002e to friend)!
        int sInv = subject.World.RpcSnapshot().Count, fInv = friend.World.RpcSnapshot().Count;
        friend.SendRpc(GroupInvite(Team, subject.Handle, ""));
        await WaitSinceAsync(subject, sInv, "80 8f 0c 00", "subject receives friend invite before ignoring");
        int sIg = subject.World.RpcSnapshot().Count;
        subject.SendRpc(BuildIgnoreRpc(0xe0, friend.Handle));
        await WaitSinceAsync(subject, sIg, "80 e1", "subject ignores friend");
        await WaitSinceAsync(friend, fInv, $"6f 03 08 00 {Le(0x0d00002eu)}", "ignoring cancels pending Team invite and notifies inviter");

        // Clean up: subject unignores friend, friend disbands solo team, then subject invites friend and joins cleanly!
        int sUnig = subject.World.RpcSnapshot().Count;
        subject.SendRpc(BuildIgnoreRpc(0xe2, friend.Handle));
        await WaitSinceAsync(subject, sUnig, "80 e3", "subject unignores friend");
        friend.SendRpc("77 03");
        await Task.Delay(150);

        int fOk = friend.World.RpcSnapshot().Count, sOk = subject.World.RpcSnapshot().Count;
        subject.SendRpc(GroupInvite(Team, friend.Handle, ""));
        await WaitSinceAsync(friend, fOk, "80 8f 0c 00", "control invite arrives after unignore");
        friend.SendRpc(InviteAnswer(Team, 0, subject.Handle));
        await WaitSinceAsync(friend, fOk, "80 8e", "control invite joins team");
        await WaitSinceAsync(subject, sOk, $"70 03 {Le(friend.CharId)}", "subject sees friend join");
        subject.SendRpc("77 03");
        await WaitSinceAsync(friend, fOk, "77 03", "control team disbands cleanly");

        Check.Equal(0,
            subject.World.Problems.Count + friend.World.Problems.Count + other.World.Problems.Count + far.World.Problems.Count,
            "Mission Team invite refusal packets decode cleanly");
    }
}
