namespace HeadlessClient;

/// <summary>
/// The caster's ranged free-attack lines (generic_free_attacks.py AbilityRangeFreeAttack / AbilityThrowFreeAttack):
/// 81 67 0x7a0002d5 "Your %1z affects %3s." on a hit and 0x7a000217 "Your %1z misses %3s." on a deflection, naming the
/// special by id (type 08) with [attack, 0, defense, 0].
/// </summary>
public static class RangedContestLines
{
    public const uint CasterHit = 0x7a0002d5, CasterMiss = 0x7a000217;

    public static bool IsCaster(RpcRecord rpc, bool hit, ushort ability, string target)
    {
        byte[] b = rpc.Bytes;
        if (b.Length < 25 || b[0] != 0x81 || b[1] != 0x67) return false;
        if (BitConverter.ToUInt32(b, 6) != (hit ? CasterHit : CasterMiss) || BitConverter.ToUInt32(b, 11) != ability || b[22] != 0x08)
            return false;
        int name2 = BitConverter.ToUInt16(b, 4);
        if (name2 + 2 > b.Length) return false;
        int length = BitConverter.ToUInt16(b, name2);
        return name2 + 2 + length <= b.Length && length >= 1 &&
            System.Text.Encoding.ASCII.GetString(b, name2 + 2, length - 1) == target;
    }
}
