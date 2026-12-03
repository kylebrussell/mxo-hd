using hds;

namespace HeadlessClient;

/// <summary>Shared profile for the headless and native Taunt (647) redpill-line checks.</summary>
public static class TauntRedpillFixture
{
    public const ushort Taunt = 647;
    public const int Level = 50;
    public static readonly ushort[] Abilities = new ushort[] { 2, 17, Taunt }
        .SelectMany(id => AbilityPrerequisites.Current.Closure(id).Keys.Append(id)).Distinct().Order().ToArray();

    /// <summary>tempmods.py TauntAggro human branch: caster ID_ABILITY_CANNOT_TAUNT_HUMANS, target ID_CLIENT_ABILITY_TAUNT_TARGET.</summary>
    public const uint CasterLine = 0x600000f5, TargetLine = 0xc6001950;

    public static bool IsLine(RpcRecord rpc, uint id, string caster, string target)
    {
        byte[] b = rpc.Bytes;
        if (b.Length < 25 || b[0] != 0x81 || b[1] != 0x67 || BitConverter.ToUInt32(b, 6) != id || BitConverter.ToUInt32(b, 11) != Taunt)
            return false;
        string text = System.Text.Encoding.ASCII.GetString(b);
        return text.Contains(caster + "\0", StringComparison.Ordinal) && text.Contains(target + "\0", StringComparison.Ordinal);
    }
}
