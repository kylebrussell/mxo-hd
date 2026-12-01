using HeadlessClient;
using hds;

namespace NativeQa.Modes;

/// <summary>
/// CSR110 as a fresh level 1 character at the Mara Central hardline, with dev commands on for ?progression and
/// HardlineUploadRequired on so the login hardline list is the character's own (Mara Central only)
/// (docs/PROGRESSION-PARITY.md). Every level, Info and attribute change after login goes through the ordinary handlers.
/// </summary>
public sealed class ProgressionMode : NativeQaMode
{
    public override string Name => "progression";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, 17000, 2300,
        new[] { "DELETE FROM inventory WHERE charId=110" },
        new[] { "UPDATE char_abilities SET level=1 WHERE char_id=110", AttributeAllocationFixture.Seed(110) },
        new[] { "UPDATE characters SET level=1,exp=0,cash=0,y=495,rotation=0,"
            + "healthC=150,healthM=150,innerStrC=100,innerStrM=100,pvpflag=0 WHERE charId=110",
            // HardlineUploadRequired is on (below), so the login list holds only these rows: Mara Central (1/152), known.
            "DELETE FROM char_hardlines WHERE char_id=110",
            "INSERT INTO char_hardlines(char_id,hl_id,district_id,added) VALUES (110,152,1,NOW())" },
        DevCommands: true,
        // With it off the login list names every hardline, so the stock booth never offers Synchronize (PR1429 native QA).
        environmentOverrides: new Dictionary<string,string> { ["HEADLESS_HARDLINE_UPLOAD_REQUIRED"] = "1" },
        readyMessages: new[]
        {
            "CSR110 is level 1, 0 XP, 0 Info, HP 150, IS 100, base attributes, Awakened 1 loaded, at the Mara Central hardline. "
            + "Type ?progression status, then ?progression nearlevel 3 (expect +4999 XP, one level-up effect, level 2, max HP 200, "
            + "max IS 103). Then ?progression kill (expect +391 XP, level 3, the level 3 advice window, max HP 250, max IS 106). "
            + "Then ?progression info 800, open Upgrade > Abilities and raise Awakened to 2 (Info 0). "
            + "Then spend both attribute points (a third is refused). Relog and check level 3, 5390 XP and the points."
            + " Hardline discovery: ?progression unsync (expect 'Hardline 1/152 forgotten; ... Relog so the booth offers "
            + "Synchronize.'), relog, then click the Mara Central booth: it offers Synchronize, which pays the discovery XP once."
        });
}
