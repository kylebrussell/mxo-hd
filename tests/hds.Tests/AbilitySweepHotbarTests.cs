using System.Buffers.Binary;
using System.Security.Cryptography;
using HeadlessClient;
using NativeQa;

namespace hds.Tests;

public class AbilitySweepHotbarTests
{
    private static readonly ushort[] Abilities = { 132, 267, 133, 260, 262, 428, 430, 412 };

    [Fact]
    public void SweepLoadRequestMatchesNativeCaptureInFull()
    {
        var request = MarginSession.StockCharacterLoadRequest(110);
        Assert.Equal(190, request.Length);
        Assert.Equal("C68FC42E76B2300574151AE4DCF23AB4D71F1A14394ED0752EC986677494500A",
            Convert.ToHexString(SHA256.HashData(request)));
    }

    [Fact]
    public void ReplacesOnlyPageTwoSlotsOneThroughEightAndKeepsAllFollowingBytes()
    {
        byte[] oldMacro = { 0, 3, 4, 0, 0, 0, 1, 0, 0, 0, (byte)'x', 0 };
        byte[] replaced = { 1, 2, 0, 0, 0, 0, 99, 0, 0, 0 };
        byte[] tactic = { 1, 8, 7, 0, 0, 0, 11, 12, 13 };
        byte[] inventory = { 7, 0, 1, 0, 0, 0, 11, 0, 0, 0, 12, 0, 0, 0, 13, 0, 0, 0 };
        byte[] macro = { 8, 1, 4, 0, 0, 0, 255, 255, 255, 255, 1, 0, 0, 0, (byte)'M', 0, 1, 0, 0, 0, (byte)'x', 0 };
        byte[] tail = Enumerable.Range(0, 100).Select(value => (byte)value).ToArray();
        byte[] template = Template(tail, oldMacro, replaced, tactic, inventory, macro);

        byte[] seeded = AbilitySweepHotbar.Seed(template, Abilities);
        int recordsStart = 16 + oldMacro.Length;
        Assert.Equal(12u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(12)));
        Assert.Equal(oldMacro, seeded[16..recordsStart]);
        for (byte slot = 0; slot < Abilities.Length; slot++)
        {
            int start = recordsStart + 10 * slot;
            Assert.Equal(1, seeded[start]);
            Assert.Equal(slot, seeded[start + 1]);
            Assert.Equal(0u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(start + 2)));
            Assert.Equal((uint)Abilities[slot], BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(start + 6)));
        }
        int tailStart = recordsStart + 80 + tactic.Length + inventory.Length + macro.Length;
        Assert.Equal(tactic.Concat(inventory).Concat(macro).Concat(tail).ToArray(), seeded[(recordsStart + 80)..]);
        Assert.Equal((uint)(tailStart + 32), 4 + BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(4)));
        Assert.Equal(seeded, AbilitySweepHotbar.Seed(seeded, Abilities));
    }

    [Fact]
    public void ShortPlanUsesItsOwnOrderAndKeepsTheFollowingSlots()
    {
        ushort[] actions = { 1071, 1073, 158 };
        byte[] untouched = { 1, 3, 0, 0, 0, 0, 99, 0, 0, 0 };
        byte[] original = Template(new byte[48], untouched);
        var plan = new NativeQaModePlan(new ushort[] { 245, 251, 158 }, 0, 0,
            Array.Empty<string>(), Array.Empty<string>(), Array.Empty<string>(), hotbarAbilities: actions);
        actions[0] = 1;

        byte[] seeded = AbilitySweepHotbar.Seed(original, plan.HotbarAbilities);
        Assert.Equal(new ushort[] { 1071, 1073, 158 }, plan.HotbarAbilities);
        Assert.Equal(new[] { "Open stock hotbar page 2.", "slot 1 = ability 1071", "slot 2 = ability 1073", "slot 3 = ability 158" }, plan.ReadyMessages);
        Assert.Equal(4u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(12)));
        Assert.Equal(1071u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(22)));
        Assert.Equal(1073u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(32)));
        Assert.Equal(158u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(42)));
        Assert.Equal(untouched, seeded[46..56]);
    }

    [Fact]
    public void WithdrawalPlanSeedsTheStockTacticAfterTheThreeStyles()
    {
        var plan = new NativeQa.Modes.StarterStyleWithdrawalMode().Plan;
        byte[] oldSlot = { 1, 3, 0, 0, 0, 0, 99, 0, 0, 0 };
        byte[] followingSlot = { 1, 4, 0, 0, 0, 0, 27, 0, 0, 0 };
        byte[] template = Template(new byte[48], oldSlot, followingSlot);
        byte[] seeded = AbilitySweepHotbar.Seed(template, plan.HotbarAbilities, plan.HotbarWithdraw);

        Assert.Contains("slot 4 = Withdraw", plan.ReadyMessages);
        Assert.Equal(5u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(12)));
        Assert.Equal(new byte[] { 1, 3, 7, 0, 0, 0, 2, 0, 4 }, seeded[46..55]);
        Assert.Equal(followingSlot, seeded[55..65]);
        Assert.Equal(seeded, AbilitySweepHotbar.Seed(seeded, plan.HotbarAbilities, plan.HotbarWithdraw));
    }

    [Fact]
    public void PlayerControlPlanKeepsBothStagedHotbarPagesAndSelectionBytes()
    {
        var plan = new NativeQa.Modes.MartialPlayerControlMode().Plan;
        byte[] tail = Enumerable.Range(0, 48).Select(i => (byte)i).ToArray();
        byte[] original = Template(tail);
        byte[] seeded = AbilitySweepHotbar.Seed(original, plan.HotbarAbilities, pageThree: plan.HotbarPageThree);
        Assert.Equal(new ushort[] { 133, 259, 427, 430, 262, 429 }, plan.HotbarAbilities);
        Assert.Equal(new ushort[] { 132, 536, 265, 532, 534 }, plan.HotbarPageThree);
        Assert.Equal(plan.HotbarAbilities.Skip(1).Concat(plan.HotbarPageThree.Skip(1)), MartialPlayerControlQa.FixedAbilityIds);
        Assert.Equal(11u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(12)));
        Assert.Equal(new byte[] { 2, 0, 0, 0, 0, 0, 132, 0, 0, 0 }, seeded[76..86]);
        Assert.Equal(new byte[] { 2, 4, 0, 0, 0, 0, 22, 2, 0, 0 }, seeded[116..126]);
        Assert.Equal(tail, seeded[126..]);
        Assert.Equal(seeded, AbilitySweepHotbar.Seed(seeded, plan.HotbarAbilities, pageThree: plan.HotbarPageThree));
    }

    [Fact]
    public void DecompilePlanSeedsThreeInventoryShortcutsWithTheirStockDescriptors()
    {
        var plan = new NativeQa.Modes.StarterDecompileSkillMode().Plan;
        byte[] untouched = { 1, 4, 0, 0, 0, 0, 99, 0, 0, 0 };
        byte[] tail = Enumerable.Range(0, 48).Select(i => (byte)i).ToArray();
        byte[] template = Template(tail, untouched);
        byte[] seeded = AbilitySweepHotbar.Seed(template, plan.HotbarAbilities, inventory: plan.HotbarInventory);

        Assert.Equal(5u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(12)));
        Assert.Equal(new byte[] { 1, 0, 0, 0, 0, 0, 20, 1, 0, 0 }, seeded[16..26]);
        Assert.Equal(Convert.FromHexString("01010100000003000000650200000000000c"), seeded[26..44]);
        Assert.Equal(Convert.FromHexString("01020100000001000000f70400000000000c"), seeded[44..62]);
        Assert.Equal(Convert.FromHexString("01030100000002000000130200000000000c"), seeded[62..80]);
        Assert.Equal(untouched.Concat(tail).ToArray(), seeded[80..]);
        Assert.Contains("slot 2 = Item Decompiler (bag slot 3, GOID 613)", plan.ReadyMessages);
        Assert.Equal(seeded, AbilitySweepHotbar.Seed(seeded, plan.HotbarAbilities, inventory: plan.HotbarInventory));
    }

    [Fact]
    public void DetectionPlanSeedsBothToolShortcutsWithTheirStockDescriptors()
    {
        var plan = new NativeQa.Modes.AwakenedDetectionBoundaryMode().Plan;
        byte[] untouched = { 1, 4, 0, 0, 0, 0, 99, 0, 0, 0 };
        byte[] tail = Enumerable.Range(0, 48).Select(i => (byte)i).ToArray();
        byte[] template = Template(tail, untouched);
        byte[] seeded = AbilitySweepHotbar.Seed(template, plan.HotbarAbilities, inventory: plan.HotbarInventory);

        Assert.Equal(3u, BinaryPrimitives.ReadUInt32LittleEndian(seeded.AsSpan(12)));
        Assert.Equal(Convert.FromHexString("01000100000008000000540900000000000c"), seeded[16..34]);
        Assert.Equal(Convert.FromHexString("01010100000001000000a60100000000000c"), seeded[34..52]);
        Assert.Equal(untouched.Concat(tail).ToArray(), seeded[52..]);
        Assert.Contains("slot 1 = Concealment Countermeasure Tool (bag slot 8, GOID 2388)", plan.ReadyMessages);
        Assert.Equal(seeded, AbilitySweepHotbar.Seed(seeded, plan.HotbarAbilities, inventory: plan.HotbarInventory));
    }

    [Fact]
    public void RefusesMalformedMacroAndUnrecognizedShortcutTypes()
    {
        byte[] tail = new byte[48];
        Assert.Throws<InvalidDataException>(() => AbilitySweepHotbar.Seed(
            Template(tail, new byte[] { 0, 0, 4, 0, 0, 0, 255, 255, 255, 255, 2, 0, 0, 0 }), Abilities));
        Assert.Throws<InvalidDataException>(() => AbilitySweepHotbar.Seed(
            Template(tail, new byte[] { 0, 0, 8, 0, 0, 0 }), Abilities));
    }

    [Fact]
    public void ManualSetupMessagesDescribeAbilitiesWithdrawInventoryAndPageThree()
    {
        var aggro = AbilitySweepHotbar.ManualSetupMessages(new NativeQa.Modes.MultiNpcAggroMode().Plan, "C:\\missing\\cui.cfg");
        Assert.Contains(aggro, m => m.Contains("C:\\missing\\cui.cfg") && m.Contains("type 0c"));
        Assert.Contains(aggro, m => m.Contains("slot 1 = ability 17"));
        Assert.Contains(aggro, m => m.Contains("--capture-cui-template") && m.Contains(AbilitySweepHotbar.ClientProfileTemplatePath()));

        var withdraw = AbilitySweepHotbar.ManualSetupMessages(new NativeQa.Modes.StarterStyleWithdrawalMode().Plan);
        Assert.Contains(withdraw, m => m.Contains("slot 4 = Withdraw"));

        var decompile = AbilitySweepHotbar.ManualSetupMessages(new NativeQa.Modes.StarterDecompileSkillMode().Plan);
        Assert.Contains(decompile, m => m.Contains("Item Decompiler") && m.Contains("bag slot 3") && m.Contains("GOID 613"));

        var twoPages = AbilitySweepHotbar.ManualSetupMessages(new NativeQa.Modes.MartialPlayerControlMode().Plan);
        Assert.Contains(twoPages, m => m.StartsWith("Manual hotbar page 3:"));

        var noHotbar = AbilitySweepHotbar.ManualSetupMessages(new NativeQa.Modes.ShadowReadyPresentationMode().Plan);
        Assert.Empty(noHotbar);
    }

    [Fact]
    public void CaptureTemplateValidatesCopiesFromFileOrClientDirAndRejectsCorruptFiles()
    {
        string work = Path.Combine(Path.GetTempPath(), "mxo-cui-capture-test-" + Guid.NewGuid().ToString("N")[..8]);
        Directory.CreateDirectory(work);
        try
        {
            byte[] valid = Template(new byte[48], new byte[] { 1, 0, 0, 0, 0, 0, 17, 0, 0, 0 });
            string clientDir = Path.Combine(work, "MxO");
            string profileFile = Path.Combine(clientDir, "Profiles", "CSR_AbilityQA", "CSR_Tester_6E", "cui.cfg");
            Directory.CreateDirectory(Path.GetDirectoryName(profileFile)!);
            File.WriteAllBytes(profileFile, valid);

            string dest1 = Path.Combine(work, "out", "from-dir.cfg");
            var fromDir = AbilitySweepHotbar.CaptureTemplate(clientDir, dest1);
            Assert.Equal(Path.GetFullPath(dest1), fromDir.DestinationPath);
            Assert.Equal(valid.Length, fromDir.Bytes);
            Assert.Equal(1u, fromDir.ShortcutCount);
            Assert.Equal(valid, File.ReadAllBytes(dest1));

            string dest2 = Path.Combine(work, "out", "from-file.cfg");
            var fromFile = AbilitySweepHotbar.CaptureTemplate(profileFile, dest2);
            Assert.Equal(valid, File.ReadAllBytes(dest2));

            string badFile = Path.Combine(work, "bad.cfg");
            File.WriteAllBytes(badFile, new byte[] { 1, 2, 3, 4 });
            string destBad = Path.Combine(work, "out", "should-not-exist.cfg");
            Assert.Throws<InvalidDataException>(() => AbilitySweepHotbar.CaptureTemplate(badFile, destBad));
            Assert.False(File.Exists(destBad));
        }
        finally
        {
            Directory.Delete(work, recursive: true);
        }
    }

    [Fact]
    public void TheStockClientProfileLivesUnderAppDataAndFeedsAMissingTemplate()
    {
        // 7.6005 writes %APPDATA%\The Matrix Online\Profiles\<account>\<handle>_<charId hex>\cui.cfg, not under MxO.
        string profile = AbilitySweepHotbar.ClientProfileTemplatePath("Codex_SecondQA");
        Assert.Equal(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "The Matrix Online",
            "Profiles", "Codex_SecondQA", "CSR_Tester_6E", "cui.cfg"), profile);

        string work = Path.Combine(Path.GetTempPath(), "mxo-cui-profile-test-" + Guid.NewGuid().ToString("N")[..8]);
        string? previous = Environment.GetEnvironmentVariable(AbilitySweepHotbar.TemplateVariable);
        Directory.CreateDirectory(work);
        try
        {
            // An explicit template path still wins; the profile only feeds a missing one.
            string stock = Path.Combine(work, "cui.cfg");
            File.WriteAllBytes(stock, Template(new byte[48], new byte[] { 1, 0, 0, 0, 0, 0, 17, 0, 0, 0 }));
            Environment.SetEnvironmentVariable(AbilitySweepHotbar.TemplateVariable, stock);
            byte[]? seeded = AbilitySweepHotbar.FromEnvironment(new ushort[] { 2, 17 }, required: true,
                clientProfileTemplate: Path.Combine(work, "absent.cfg"));
            Assert.NotNull(seeded);
            Assert.Equal(2u, AbilitySweepHotbar.ValidateTemplate(seeded!));
        }
        finally
        {
            Environment.SetEnvironmentVariable(AbilitySweepHotbar.TemplateVariable, previous);
            Directory.Delete(work, recursive: true);
        }
    }

    private static byte[] Template(byte[] tail, params byte[][] records)
    {
        int recordBytes = records.Sum(record => record.Length);
        byte[] header = new byte[16];
        BinaryPrimitives.WriteUInt32LittleEndian(header, 2);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(4), (uint)(12 + recordBytes + 32));
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(8), 1);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(12), (uint)records.Length);
        return header.Concat(records.SelectMany(record => record)).Concat(tail).ToArray();
    }
}
