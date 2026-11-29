using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class FactionInfoParityMode : NativeQaMode
{
    private const int CsrX = 17000, OtherX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string OfflineCap = "QAFriend", OnlineCap = "QAOther";

    public override string Name => "faction-info-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64 WHERE charId={Owner};"
        },
        new[]
        {
            Scenarios.FactionInfoParitySeedSql("CSR_Tester", OfflineCap, OnlineCap),
            $"UPDATE characters SET x={OtherX},y={Y},z={Z},rotation=192 WHERE handle='{OnlineCap}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {OnlineCap} ({OtherX},{Y},{Z}); {OfflineCap} is intentionally offline with stale DB is_online=1.",
            $"Open the Faction window on CSR (F or Phone -> Faction). Expect world-entry 7c mode-1 with alignment=3 (Merovingian, NOT Zion 1), name '{Scenarios.FactionParityMeroName}', bank {Scenarios.FactionParityMoney}; and 7c mode-2 with {Scenarios.FactionParityLeadCrew} (CSR_Tester, online), {Scenarios.FactionParityOnCrew} ({OnlineCap}, online), and {Scenarios.FactionParityOffCrew} ({OfflineCap}, offline despite stale DB is_online=1).",
            $"Target {OnlineCap} (/target {OnlineCap} or click) and verify their faction name resolves to '{Scenarios.FactionParityMeroName}' (80 f4 -> 80 f5)."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, OtherX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        if (context.StockProbe is { } probeBeforeHelper)
            await probeBeforeHelper.EnterWorldAsync();

        var onlineCap = await HeadlessPlayer.LoginAsync(context.Address, OnlineCap, OnlineCap);
        context.Helpers.Add(OnlineCap, onlineCap);
        await onlineCap.EnterWorldAsync();

        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, onlineCap);

        if (context.StockProbe is { } probe)
        {
            // Probe logged in before AfterStartAsync started QAOther; verify alignment, offline stale-DB suppression, and 80 f4 -> 80 f5 on probe,
            // and verify live online status for BOTH CSR_Tester and QAOther (despite stale DB is_online=0) on QAOther's login 7c.
            await Scenarios.ProveFactionInfoParityAsync(probe, OfflineCap, OnlineCap, expectedMasterCharId: probe.CharId, expectOnlineCaptain: false);
            await Scenarios.ProveFactionInfoParityAsync(onlineCap, OfflineCap, OnlineCap, expectedMasterCharId: probe.CharId, expectOnlineCaptain: true);
        }
        return Array.Empty<byte>();
    }
}
