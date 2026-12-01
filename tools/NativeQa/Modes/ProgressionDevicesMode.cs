using hds;

namespace NativeQa.Modes;

/// <summary>
/// CSR110 at level 10 with Open Locks and Disable Security Devices loaded and their tools in the bag, for the Pick Lock
/// and Disable experience (docs/PROGRESSION-PARITY.md 1.4). ?progression lock / panel spawn the objects.
/// </summary>
public sealed class ProgressionDevicesMode : NativeQaMode
{
    public override string Name => "progression-devices";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 142, 218 }, 17000, 2300,
        new[] { "DELETE FROM inventory WHERE charId=110" },
        new[] { "UPDATE char_abilities SET level=LEAST(level,10) WHERE char_id=110" },
        new[] { "UPDATE characters SET level=10,exp=" + PlayerProgression.ExperienceForLevel(10) + ",cash=0,y=495,rotation=0,"
            + "healthC=600,healthM=600,innerStrC=127,innerStrM=127,pvpflag=0 WHERE charId=110",
            "INSERT INTO inventory(charId,goid,slot,count) VALUES (110,4,30,1),(110,616,31,1)" },
        DevCommands: true, loadAbilityAncestors: true,
        readyMessages: new[]
        {
            "CSR110 is level 10 with Open Locks and Disable Security Devices loaded, a lockpick and a disable tool in the bag. "
            + "Type ?progression lock: a locked Wall Safe appears at your feet, under the camera, so step back a couple of metres first. Pick Lock it: expect 'Lock Picked Successfully!' and "
            + "+3015 XP. Pick Lock is then gone from its menu. Type ?progression panel (step back again) and use Disable on the Security Panel: expect "
            + "ACCESS GRANTED or ALARM TRIGGERED and +3015 XP either way; using it again pays nothing."
        });
}
