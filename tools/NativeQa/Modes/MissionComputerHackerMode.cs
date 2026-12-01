using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class MissionComputerHackerMode : NativeQaMode
{
    public override string Name => "mission-computer-hacker";

    public override NativeQaModePlan Plan { get; } = new(
        MachinesCriticalFixture.Abilities.Select(row => row.Ability).ToArray(), 17000, 2300,
        Array.Empty<string>(),
        new[] { "UPDATE char_abilities SET level=LEAST(level,2) WHERE char_id=110 AND slot<520" },
        new[]
        {
            $"UPDATE characters SET level=19,exp={PlayerProgression.ExperienceForLevel(19)},y=495,alignment=2," +
            "healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000,pvpflag=0 WHERE charId=110"
        },
        DevCommands: true,
        environmentOverrides: new()
        {
            ["MXO_MISSION_SITE_QA_SEED"] = "201101",
            ["MXO_QA_MISSION_PHASE_COMMAND"] = "1",
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0"
        },
        readyMessages: new[]
        {
            "Use ?missionphase 201103 1. This starts the ordinary Camillo room with goal 1 open and bypasses the contact chain.",
            "Open the printed street door and enter the lobby. In the stock lift choose Open. Wait for the Operator's 'Sending you to the right floor' and for the ride to finish on the mission floor.",
            "After the stock lift ride finishes, follow the printed Computer object 1 stand and facing. The assisted ?tp is only valid after that ride.",
            "Use ?qaunload 52, then right-click Hack. Expect the stock combat-log line 'Hack failed! Make sure you have the Hacker ability loaded.', goal 1 still open, and no XP.",
            "Use ?qaload 52. Check [MODIFIER] source=52 stat=643 +8, then use stock Hack again and step away at once. Expect the cast bar labelled Hacker to start ([HACK-BAR] start skill643=8 seconds=9.4, PacketLog 80 ac 34 00 00 00 ... 04 00 00 00 66 66 16 41), then stop with Interrupted when you move ([HACK-BAR] cancel reason=1, 80 ad 34 00 00 00 01). Goal 1 stays open and no XP.",
            "Return to the printed stand and Hack again without moving. The bar fills for 9.4 s (server choice: clamp(10 - 643 x 0.75 / 10, 2, 20), docs/COMPUTER-HACK-ACTIVATION.md). Only when it ends expect 'Computer hacked successfully!', one goal 1 completion, idle terminal, one 6030 XP gain ('from hacking a computer') and [HACK-BAR] complete.",
            "Try Hack again if the menu still offers it. No second bar or gain. Note how the bar text renders."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        string root = context.RepositoryRoot ?? throw new InvalidOperationException("Missing mission fixture path.");
        SectorProperties.Load(Path.Combine(root, "data", "sector_properties.csv"));
        NavMesh.UseDirectory(Path.Combine(root, "data", "navmesh"));
        await MissionCatalogSampleMode.CheckDirectSamplesAsync(context, new[] { (MachinesCriticalFixture.CamilloMission, 1) },
            requiredStandObject: 1);
        return Array.Empty<byte>();
    }
}
